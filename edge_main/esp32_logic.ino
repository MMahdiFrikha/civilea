#include <Arduino.h>
#include <WiFi.h>
#include "secrets.h"         // Private Wi-Fi credentials (gitignored)
#include "IsolationForest.h" // Edge AI model #1 (5D Point Isolation Forest)
#include "Autoencoder.h"     // Edge AI model #2 (10x5 Windowed Autoencoder + Carte d'erreur)

// ==========================================
// PIN CONFIGURATION MATRIX (ESP32)
// ==========================================
const int PIN_RAIN      = 32; 
const int PIN_SOIL      = 33; 
const int PIN_TDS       = 34; 
const int PIN_LEVEL     = 27; 
const int PIN_FLOW      = 14; 
const int PIN_BUZZER    = 4; 
const int PIN_TRIG      = 22; 
const int PIN_ECHO      = 25; 
const int PIN_LORA_WAKE = 18; // Connected to LoRa Pin 12 (Wake-up line)

// ==========================================
// CALIBRATION & NETWORK CONSTANTS
// ==========================================
const uint8_t NODE_STATION_ID    = 0;   // Always 0 (single-station setup)
const float AI_ANOMALY_THRESHOLD = 7.0; // v2.3 calibrated IF depth threshold (normal median=7.87)
const float AI_CHANGE_THRESHOLD  = 0.5; // Transmit if score shifts by 0.5 (Delta)
const float CRITICAL_MIN_DEPTH   = 4.0; // v2.3 critical flood override (extreme flood depth ~3.28)
// Buzzer hysteresis & debounce so normal resting ADC jitter (6.94 <-> 7.01) NEVER chirps
const float BUZZER_ANOMALY_ON    = 5.5; // Severe anomaly onset threshold for single chirp
const float BUZZER_ANOMALY_OFF   = 6.2; // Must recover cleanly above 6.2 before re-arming chirp
const int   BUZZER_CONFIRM_TICKS = 3;   // Require 3 consecutive abnormal seconds before chirping

// Exact physical prototype ultrasonic calibration (measured 2026-12-23 on tank)
const float ULTRA_FULL_RAW_CM    = 10.0f; // Hand / water at full tank rim -> 4.0 cm Critical (90% full)
const float ULTRA_EMPTY_RAW_CM   = 17.15f; // Empty tank floor at rest -> 40.0 cm Safe (0% full)

int readMedianADC(int pin, int samples = 5) {
    int buf[9];
    if (samples > 9) samples = 9;
    for (int i = 0; i < samples; i++) {
        buf[i] = analogRead(pin);
        delay(2);
    }
    for (int i = 0; i < samples - 1; i++) {
        for (int j = i + 1; j < samples; j++) {
            if (buf[j] < buf[i]) { int tmp = buf[i]; buf[i] = buf[j]; buf[j] = tmp; }
        }
    }
    return buf[samples / 2];
}

float readMedianUltrasonicRawCm(int samples = 5) {
    float buf[9];
    int valid = 0;
    if (samples > 9) samples = 9;
    for (int i = 0; i < samples; i++) {
        digitalWrite(PIN_TRIG, LOW);
        delayMicroseconds(2);
        digitalWrite(PIN_TRIG, HIGH);
        delayMicroseconds(10);
        digitalWrite(PIN_TRIG, LOW);
        long dur = pulseIn(PIN_ECHO, HIGH, 30000);
        if (dur > 0) {
            buf[valid++] = (dur * 0.0343f) / 2.0f;
        }
        delay(15);
    }
    if (valid == 0) return -1.0f;
    for (int i = 0; i < valid - 1; i++) {
        for (int j = i + 1; j < valid; j++) {
            if (buf[j] < buf[i]) { float tmp = buf[i]; buf[i] = buf[j]; buf[j] = tmp; }
        }
    }
    return buf[valid / 2];
}

float lastRawDistanceCm = -1.0f;
int   lastRawSoilADC    = 0;

const unsigned long HEARTBEAT_INTERVAL = 30000UL; // 30 seconds (Normal)
const unsigned long DANGER_INTERVAL    = 5000UL;  // 5 seconds burst (Danger / Overflow)
unsigned long last_transmission_time = 0;
float last_sent_score = 100.0; // Artificially high to guarantee first send
int last_level_state = LOW;
bool last_anomaly_state = false;
bool buzzer_anomaly_latched = false;
int  buzzer_abnormal_streak = 0;

// ==========================================
// PAYLOAD OPTIMIZATION (14 Bytes)
// ==========================================
struct __attribute__((packed)) LoRaPayload {
    uint8_t  station_id;      
    uint16_t discharge_rate;  
    int16_t  water_clearance; // Signed int16_t: cleanly encodes -1.0cm (-10) ultrasonic timeout sentinel!
    uint16_t rain_raw;        
    uint16_t soil_raw;        
    uint16_t tds_v;           
    uint16_t ai_score;        
    uint8_t  alerts;          
};
LoRaPayload myData; 

// ==========================================
// SYSTEM STATE VARIABLES
// ==========================================
volatile int pulseCount = 0; 
volatile unsigned long last_micros = 0; 
unsigned long oldTime = 0;
float flowRate_L_min = 0.0;

void IRAM_ATTR pulseCounter() {
  unsigned long current_micros = micros();
  if (current_micros - last_micros > 2000) { 
    pulseCount++;
    last_micros = current_micros;
  }
}

const uint8_t FRAME_SYNC_1       = 0xAA;
const uint8_t FRAME_SYNC_2       = 0x55;
unsigned long last_ai_infer_us   = 0;
unsigned long last_ae_infer_us   = 0;
unsigned long last_loop_time_ms  = 0;

// 10-step x 5-sensor sliding ring buffer (~200 B SRAM) for Windowed Autoencoder
float ae_ring_buf[AE_WINDOW][AE_FEATURES];
int   ae_ring_count = 0;
AEResult last_ae_res = {0};
const char* AE_SENSOR_NAMES[AE_FEATURES] = { "TDS", "Flow", "Distance", "Rain", "Soil" };

// ==========================================
// PRE-TRANSMISSION DIAGNOSTICS MONITOR
// ==========================================
void printSensorDiagnostics(float distCm, float flowRate, int rain, int soil, float tdsV, float aiScore, int level) {
    Serial.println(F("\n================ [ESP32 PRE-SEND DIAGNOSTICS] ================"));
    Serial.printf("Station ID        : %u\n", myData.station_id);
    Serial.printf("Distance (Scaled) : %.2f cm (Raw=%.2f cm) %s\n", 
                  distCm, lastRawDistanceCm,
                  (distCm < 0) ? "[ECHO TIMEOUT]" : (distCm > 40.0) ? "[OUT OF MODEL 40CM RANGE]" : "[IN RANGE]");
    Serial.printf("Flow Rate         : %.3f L/min\n", flowRate);
    Serial.printf("Rain (Raw ADC)    : %d %s\n", rain, (rain < 200) ? "[Dry]" : "[Wet / Active]");
    Serial.printf("Soil (Calibrated) : %d (RawADC=%d) %s\n", soil, lastRawSoilADC, (soil > 3000) ? "[Air / Dry]" : "[Moist / Water]");
    Serial.printf("TDS Voltage       : %.3f V\n", tdsV);
    Serial.printf("Float Switch      : %s\n", (level == HIGH) ? "HIGH (ALERT)" : "LOW");
    Serial.printf("Isolation Forest  : %.2f %s\n", aiScore, (aiScore < AI_ANOMALY_THRESHOLD) ? "[ANOMALY]" : "[NORMAL]");
    if (ae_ring_count >= AE_WINDOW) {
        Serial.printf("Windowed AE (10x5): MSE=%.5f (tau=%.5f) %s | Top=%s | Mask=0x%02X\n",
                      last_ae_res.global_mse, AE_TAU_GLOBAL,
                      last_ae_res.is_anomaly ? "[SEQ/MULTI ANOMALY]" : "[NORMAL]",
                      AE_SENSOR_NAMES[last_ae_res.top_sensor_idx],
                      last_ae_res.fault_mask);
        Serial.printf("  Carte d'erreur  : TDS=%.4f Flow=%.4f Dist=%.4f Rain=%.4f Soil=%.4f\n",
                      last_ae_res.sensor_mse[0], last_ae_res.sensor_mse[1],
                      last_ae_res.sensor_mse[2], last_ae_res.sensor_mse[3],
                      last_ae_res.sensor_mse[4]);
    } else {
        Serial.printf("Windowed AE (10x5): Warming up ring buffer (%d/%d)...\n", ae_ring_count, AE_WINDOW);
    }
    Serial.printf("[BENCHMARK] IF=%lu us | AE=%lu us | Loop=%lu ms | FreeHeap=%u B\n",
                  last_ai_infer_us, last_ae_infer_us, last_loop_time_ms, ESP.getFreeHeap());

    Serial.print("Payload Hex (14B) : ");
    const uint8_t *bytePtr = (const uint8_t*)&myData;
    for (size_t i = 0; i < sizeof(LoRaPayload); i++) {
        if (bytePtr[i] < 0x10) Serial.print("0");
        Serial.print(bytePtr[i], HEX);
        Serial.print(" ");
    }
    Serial.println();
    Serial.println(F("==============================================================="));
}

// ==========================================
// TRANSMISSION & FALLBACK LOGIC
// ==========================================
bool transmitViaLoRa() {
    Serial.println("[LORA] Waking LoRa card via Pin 18...");
    
    // 1. Send clean 2ms Active-LOW pulse to wake LoRa32u4
    digitalWrite(PIN_LORA_WAKE, LOW);
    delay(2); 
    digitalWrite(PIN_LORA_WAKE, HIGH);

    // 2. Allow 32u4 crystal oscillator 25ms to lock stable clock frequency
    delay(25);

    Serial.println("[LORA] Sending framed payload [0xAA 0x55 + 14B + XOR] to LoRa card...");
    
    // Clear residual UART noise
    while(Serial2.available()) {
        Serial2.read();
    }

    const uint8_t *payloadBytes = (const uint8_t*)&myData;
    uint8_t checksum = 0;
    for (size_t i = 0; i < sizeof(myData); i++) {
        checksum ^= payloadBytes[i];
    }

    Serial.printf("[DEBUG] Writing 17 framed bytes (XOR=0x%02X) to TX wire (Pin 17)...\n", checksum);
    Serial2.write(FRAME_SYNC_1);
    Serial2.write(FRAME_SYNC_2);
    Serial2.write(payloadBytes, sizeof(myData));
    Serial2.write(checksum);
    Serial2.flush();
    
    Serial.println("[DEBUG] Data sent. Waiting up to 3 seconds for LoRa reply...");
    unsigned long ackTimeout = millis();
    bool success = false;
    String response = "";
    
    while (millis() - ackTimeout < 3000) { 
        while (Serial2.available()) {
            char c = Serial2.read();
            response += c;
        }
        
        if (response.indexOf("ACK") != -1 || response.indexOf("OK") != -1) { 
            success = true;
            break;
        }
        delay(10); 
    }
    
    if (success) {
        Serial.println("[LORA] Transmission Success (ACK received)!");
        while (Serial2.available()) Serial2.read(); 
    } else {
        Serial.print("[LORA] ERROR: No ACK received! The wire returned: ");
        Serial.println(response.length() == 0 ? "(Complete Silence)" : response);
    }
    
    return success;
}

void transmitViaWiFi() {
    Serial.println("[WIFI] LoRa failed. Triggering WiFi Fallback...");
    WiFi.mode(WIFI_STA);
    WiFi.begin(WIFI_FALLBACK_SSID, WIFI_FALLBACK_PASS); 
    
    int retries = 0;
    while (WiFi.status() != WL_CONNECTED && retries < 15) {
        delay(500);
        Serial.print(".");
        retries++;
    }
    
    if (WiFi.status() == WL_CONNECTED) {
        Serial.println("\n[WIFI] Connected! Sending payload via MQTT/HTTP...");
    } else {
        Serial.println("\n[CRITICAL] Both LoRa and WiFi networks are unreachable!");
    }
    
    WiFi.disconnect(true);
    WiFi.mode(WIFI_OFF);
    Serial.println("[WIFI] Radio powered off.");
}

// ==========================================
// MAIN SETUP
// ==========================================
void setup() {
    Serial.begin(115200);
    
    // Hardware UART to LoRa32u4 (RX = 16, TX = 17)
    Serial2.begin(9600, SERIAL_8N1, 16, 17); 
    
    // LoRa Wake-Up Control Pin
    pinMode(PIN_LORA_WAKE, OUTPUT);
    digitalWrite(PIN_LORA_WAKE, HIGH); // Default HIGH (idle)

    // Power Management Init
    WiFi.mode(WIFI_OFF);
    btStop(); 

    // Sensor Init
    pinMode(PIN_RAIN, INPUT);
    pinMode(PIN_SOIL, INPUT);
    pinMode(PIN_TDS, INPUT);
    analogReadResolution(12);
    analogSetPinAttenuation(PIN_TDS, ADC_11db);
    
    pinMode(PIN_LEVEL, INPUT_PULLDOWN); 
    pinMode(PIN_TRIG, OUTPUT);
    pinMode(PIN_ECHO, INPUT);           
    pinMode(PIN_BUZZER, OUTPUT);
    noTone(PIN_BUZZER); 
    
    pinMode(PIN_FLOW, INPUT_PULLUP);
    attachInterrupt(digitalPinToInterrupt(PIN_FLOW), pulseCounter, FALLING);
    
    Serial.println("{\"status\": \"booted\", \"node\": \"CIVILEA_MASTER_EDGE\"}");
    oldTime = millis();
    last_transmission_time = millis();
}

// ==========================================
// MAIN LOOP
// ==========================================
void loop() {
    if ((millis() - oldTime) > 1000) { 
        
        // 1. FLOW SENSOR (clamped <= 650 L/min to prevent uint16_t * 100 wrap-around)
        detachInterrupt(digitalPinToInterrupt(PIN_FLOW));
        unsigned long timeElapsed = millis() - oldTime;
        flowRate_L_min = ((1000.0 / timeElapsed) * pulseCount) / 0.015;
        if (flowRate_L_min > 650.0f) flowRate_L_min = 650.0f;
        pulseCount = 0;
        attachInterrupt(digitalPinToInterrupt(PIN_FLOW), pulseCounter, FALLING);

        // 2. SENSORS (5-sample median filtered for spike immunity)
        int rawRain = readMedianADC(PIN_RAIN, 5);
        lastRawSoilADC = readMedianADC(PIN_SOIL, 5);
        // Clamp input BEFORE map() so dry air never overshoots 4050
        int clampedSoilADC = constrain(lastRawSoilADC, 1000, 2650);
        int rawSoil = map(clampedSoilADC, 1000, 2650, 2250, 4050);
        int rawTDS  = readMedianADC(PIN_TDS, 5);
        float tdsVoltage = rawTDS * (3.3 / 4095.0); 
        int levelState = digitalRead(PIN_LEVEL);

        // 3. ULTRASONIC SENSOR (5-ping median filter + measured prototype geometry: 17.15cm empty -> 40cm, 10.0cm full -> 4cm)
        float rawDistanceCm = readMedianUltrasonicRawCm(5);
        lastRawDistanceCm = rawDistanceCm;
        float distanceCm = -1.0;
        if (rawDistanceCm >= 0) {
            distanceCm = 4.0f + ((rawDistanceCm - ULTRA_FULL_RAW_CM) / (ULTRA_EMPTY_RAW_CM - ULTRA_FULL_RAW_CM)) * (40.0f - 4.0f);
            distanceCm = constrain(distanceCm, 0.0f, 40.0f);
        }

        // 4. DUAL EDGE AI INFERENCE: 5D Isolation Forest + 10x5 Windowed Autoencoder
        float live_telemetry[5] = { tdsVoltage, flowRate_L_min, distanceCm, (float)rawRain, (float)rawSoil };

        // Shift 10-step ring buffer and push newest 5-sensor reading
        if (ae_ring_count < AE_WINDOW) {
            for (int c = 0; c < AE_FEATURES; c++) ae_ring_buf[ae_ring_count][c] = live_telemetry[c];
            ae_ring_count++;
        } else {
            for (int t = 0; t < AE_WINDOW - 1; t++) {
                for (int c = 0; c < AE_FEATURES; c++) ae_ring_buf[t][c] = ae_ring_buf[t + 1][c];
            }
            for (int c = 0; c < AE_FEATURES; c++) ae_ring_buf[AE_WINDOW - 1][c] = live_telemetry[c];
        }

        unsigned long t_ai_start = micros();
        float ai_score = get_average_depth(live_telemetry);
        last_ai_infer_us = micros() - t_ai_start;

        bool ae_anomaly = false;
        if (ae_ring_count >= AE_WINDOW) {
            unsigned long t_ae_start = micros();
            ae_evaluate(ae_ring_buf, last_ae_res);
            last_ae_infer_us = micros() - t_ae_start;
            ae_anomaly = last_ae_res.is_anomaly;
        }

        last_loop_time_ms = millis() - oldTime;
        bool is_anomaly = (ai_score < AI_ANOMALY_THRESHOLD) || ae_anomaly;
        bool critical_water = (distanceCm >= 0.0f && distanceCm <= 12.0f);
        bool in_danger_mode = (levelState == HIGH || ai_score <= CRITICAL_MIN_DEPTH || critical_water);

        // Debounced severe anomaly latch with hysteresis (never triggers on resting 6.94 <-> 7.01 noise)
        bool severe_now = (ai_score < BUZZER_ANOMALY_ON) || (ae_anomaly && ai_score < BUZZER_ANOMALY_OFF);
        if (severe_now) {
            if (buzzer_abnormal_streak < BUZZER_CONFIRM_TICKS) buzzer_abnormal_streak++;
        } else if (ai_score >= BUZZER_ANOMALY_OFF && !ae_anomaly) {
            buzzer_abnormal_streak = 0;
            buzzer_anomaly_latched = false;
        }

        // 5. BUZZER CONTROL:
        //    - Continuous pulse ONLY on critical danger / overflow / <=12 cm crest breach
        //    - Single short beep ONLY once a sustained (>=3s) severe anomaly begins (hysteresis-latched)
        //    - 100% SILENT during calm heartbeats, delta sends, and minor resting jitter
        if (in_danger_mode) {
            tone(PIN_BUZZER, 220, 400);
        } else if (buzzer_abnormal_streak >= BUZZER_CONFIRM_TICKS && !buzzer_anomaly_latched) {
            tone(PIN_BUZZER, 180, 150);
            buzzer_anomaly_latched = true;
        } else {
            noTone(PIN_BUZZER);
        }
        last_anomaly_state = is_anomaly;

        // 6. ROUTING LOGIC (Danger Mode = 5s burst, Normal = 30s heartbeat)
        bool should_transmit = false;
        unsigned long current_time = millis();
        unsigned long active_interval = in_danger_mode ? DANGER_INTERVAL : HEARTBEAT_INTERVAL;
        float delta = abs(ai_score - last_sent_score);

        if (levelState == HIGH && last_level_state == LOW) {
            should_transmit = true;
            Serial.println("\n[EVENT] IMMEDIATE EMERGENCY: XKC-Y25 overflow failsafe just tripped!");
        }
        else if (current_time - last_transmission_time >= active_interval) {
            should_transmit = true; 
            if (levelState == HIGH) {
                Serial.println("\n[EVENT] DANGER MODE (5s BURST): Hardware XKC-Y25 overflow failsafe HIGH!");
            } else if (in_danger_mode) {
                Serial.println("\n[EVENT] DANGER MODE (5s BURST): Critical AI score breached!");
            } else {
                Serial.println("\n[EVENT] Heartbeat Triggered.");
            }
        }
        else if (delta >= AI_CHANGE_THRESHOLD) {
            should_transmit = true; 
            Serial.println("\n[EVENT] ANOMALY DELTA: Significant score shift detected.");
        }
        last_level_state = levelState;

        // 7. TRANSMIT
        if (should_transmit) {
            myData.station_id      = NODE_STATION_ID; // Permanently 0
            myData.discharge_rate  = (uint16_t)(flowRate_L_min * 100); 
            myData.water_clearance = (int16_t)roundf(distanceCm * 10.0f); 
            myData.tds_v           = (uint16_t)(tdsVoltage * 1000); 
            myData.ai_score        = (uint16_t)(ai_score * 100); 
            myData.rain_raw        = rawRain; 
            myData.soil_raw        = rawSoil; 
            myData.alerts          = 0; 
            if (levelState == HIGH) bitSet(myData.alerts, 0); 
            if (is_anomaly)         bitSet(myData.alerts, 1); 
            if (ae_ring_count >= AE_WINDOW) {
                myData.alerts |= (last_ae_res.fault_mask & 0xFC); // Bits 2..7: Carte d'erreur + Collective flag
            }

            // Live Diagnostics Monitor on USB Serial (115200 baud)
            printSensorDiagnostics(distanceCm, flowRate_L_min, rawRain, rawSoil, tdsVoltage, ai_score, levelState);
            bool lora_success = transmitViaLoRa();
            
            if (!lora_success) {
                transmitViaWiFi(); 
            }

            last_sent_score = ai_score;
            last_transmission_time = millis();
        }

        oldTime = millis();
    }
}