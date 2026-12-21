#include <Arduino.h>
#include <lmic.h>
#include <hal/hal.h>
#include <SPI.h>

#define STATUS_LED 13
#define PAYLOAD_SIZE 14
#define FRAME_SYNC_1 0xAA
#define FRAME_SYNC_2 0x55
#define FRAME_TIMEOUT_MS 250

// --- ThingPark Credentials (loaded from gitignored secrets.h) ---
#include "secrets.h"
void os_getArtEui (u1_t* buf) { memcpy_P(buf, APPEUI, 8); }
void os_getDevEui (u1_t* buf) { memcpy_P(buf, DEVEUI, 8); }
void os_getDevKey (u1_t* buf) { memcpy_P(buf, APPKEY, 16); }

// Pin mapping matching Send_otaa.ino
const lmic_pinmap lmic_pins = {
    .nss = 8,
    .rxtx = LMIC_UNUSED_PIN,
    .rst = 4,
    .dio = {7, 5, LMIC_UNUSED_PIN},
};

static uint8_t loraPayload[PAYLOAD_SIZE];
static osjob_t sendjob;
static bool networkJoined = false;
static bool hasNewData = false;

void onEvent (ev_t ev) {
    switch(ev) {
        case EV_JOINING:
            Serial.println(F("[LMIC] Joining network..."));
            break;
        case EV_JOINED:
            Serial.println(F("[LMIC] Successfully JOINED network!"));
            networkJoined = true;
            LMIC_setLinkCheckMode(0);
            break;
        case EV_JOIN_FAILED:
            Serial.println(F("[LMIC] Join failed"));
            break;
        case EV_TXCOMPLETE:
            Serial.println(F("[LMIC] Uplink complete"));
            digitalWrite(STATUS_LED, LOW);
            break;
        default:
            break;
    }
}

void do_send(osjob_t* j) {
    if (LMIC.opmode & OP_TXRXPEND) {
        Serial.println(F("[LMIC] Radio busy, packet waiting"));
    } else {
        // Queue unconfirmed uplink on port 1
        LMIC_setTxData2(1, loraPayload, PAYLOAD_SIZE, 0);
        digitalWrite(STATUS_LED, HIGH);
        Serial.println(F("[LMIC] Payload queued to radio"));
        hasNewData = false;
    }
}

void setup() {
    Serial.begin(115200);   // USB Monitor
    Serial1.begin(9600);    // UART to ESP32 (Pins 0 & 1)

    pinMode(STATUS_LED, OUTPUT);

    // Visual Boot Check: Blink 3 times to prove code started
    for (int i = 0; i < 3; i++) {
        digitalWrite(STATUS_LED, HIGH); delay(100);
        digitalWrite(STATUS_LED, LOW);  delay(100);
    }

    // Initialize LMIC radio stack
    os_init();
    LMIC_reset();
    LMIC_setClockError(MAX_CLOCK_ERROR * 1 / 100);

    Serial.println(F("[SYS] LoRa card ready. Listening for ESP32..."));
}

void loop() {
    // Keep LMIC scheduler running
    os_runloop_once();

    // Sync-framed UART receiver: [0xAA] [0x55] [14B payload] [1B XOR checksum]
    while (Serial1.available() > 0) {
        if (Serial1.read() != FRAME_SYNC_1) {
            continue;
        }

        // Wait briefly for second sync byte
        unsigned long tStart = millis();
        while (Serial1.available() < 1 && (millis() - tStart < FRAME_TIMEOUT_MS)) {
            os_runloop_once();
        }
        if (Serial1.available() < 1 || Serial1.read() != FRAME_SYNC_2) {
            continue;
        }

        // Wait for 14 payload bytes + 1 XOR checksum byte (15 bytes total)
        tStart = millis();
        while (Serial1.available() < (PAYLOAD_SIZE + 1) && (millis() - tStart < FRAME_TIMEOUT_MS)) {
            os_runloop_once();
        }

        if (Serial1.available() < (PAYLOAD_SIZE + 1)) {
            // Incomplete frame: wipe buffer, flush garbage, do NOT ACK or transmit
            memset(loraPayload, 0, PAYLOAD_SIZE);
            while (Serial1.available()) Serial1.read();
            Serial.println(F("[UART] Timeout waiting for 15B frame — buffer wiped"));
            break;
        }

        uint8_t rxBuf[PAYLOAD_SIZE];
        uint8_t calcChk = 0;
        for (int i = 0; i < PAYLOAD_SIZE; i++) {
            rxBuf[i] = Serial1.read();
            calcChk ^= rxBuf[i];
        }
        uint8_t rxChk = Serial1.read();

        if (rxChk != calcChk) {
            // Checksum mismatch: wipe old packet, flush UART, do NOT ACK or transmit
            memset(loraPayload, 0, PAYLOAD_SIZE);
            while (Serial1.available()) Serial1.read();
            Serial.print(F("[UART] Checksum FAIL (got 0x"));
            Serial.print(rxChk, HEX);
            Serial.print(F(", expected 0x"));
            Serial.print(calcChk, HEX);
            Serial.println(F(") — packet wiped, NO ACK"));
            break;
        }

        // Valid frame: copy to LoRa payload buffer & flush any trailing noise
        memcpy(loraPayload, rxBuf, PAYLOAD_SIZE);
        while (Serial1.available()) Serial1.read();

        delay(15);
        Serial1.print("ACK");
        Serial1.flush();

        Serial.println(F("[UART] Valid 14B frame (0xAA55 + XOR OK), ACK sent"));
        hasNewData = true;

        // Transmit exact 14-byte payload over LoRaWAN
        do_send(&sendjob);
        break;
    }
}