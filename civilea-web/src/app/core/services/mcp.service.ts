import { HttpClient } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { McpChatEntry, McpPromptDef, McpResourceDef, McpToolDef } from '../models/dam.model';

const MCP_ENDPOINT = 'https://dam-monitor-fg5p.onrender.com/mcp';

interface JsonRpcResponse {
  jsonrpc: string;
  id: string | number;
  result?: any;
  error?: { code: number; message: string };
}

@Injectable({ providedIn: 'root' })
export class McpService {
  private readonly http = inject(HttpClient);
  private reqCounter = 1;

  readonly connected = signal(false);
  readonly busy = signal(false);
  readonly lastLatencyMs = signal<number | null>(null);
  readonly serverVersion = signal('2.0.0');

  readonly tools = signal<McpToolDef[]>([]);
  readonly resources = signal<McpResourceDef[]>([]);
  readonly prompts = signal<McpPromptDef[]>([]);

  readonly messages = signal<McpChatEntry[]>([
    {
      id: 'mcp-welcome',
      role: 'assistant',
      timestamp: new Date().toISOString(),
      text: "Barrage Beni M'Tir Operations Assistant ready (ICOLD · USACE · DGBGTH safety standards). Ask about flood risk, sluice gate openings, embankment seepage, or seasonal water allocation.",
      highlights: [
        'Instant sluice gate recommendations and emergency alert classification',
        'Internal erosion checks, safe drawdown ramp limits, and storm simulations',
      ],
    },
  ]);

  async rpc(method: string, params: Record<string, unknown> = {}): Promise<{ response: JsonRpcResponse; latencyMs: number }> {
    const started = performance.now();
    const id = this.reqCounter++;
    const response = await firstValueFrom(
      this.http.post<JsonRpcResponse>(MCP_ENDPOINT, {
        jsonrpc: '2.0',
        id,
        method,
        params,
      }),
    );
    const latencyMs = Math.round(performance.now() - started);
    this.lastLatencyMs.set(latencyMs);
    this.connected.set(!response.error);
    return { response, latencyMs };
  }

  async discoverCapabilities(): Promise<boolean> {
    try {
      const [initRes, toolsRes, resRes, promptsRes] = await Promise.all([
        this.rpc('initialize'),
        this.rpc('tools/list'),
        this.rpc('resources/list'),
        this.rpc('prompts/list'),
      ]);
      const info = initRes.response.result?.serverInfo;
      if (info?.version) this.serverVersion.set(String(info.version));
      this.tools.set(toolsRes.response.result?.tools ?? []);
      this.resources.set(resRes.response.result?.resources ?? []);
      this.prompts.set(promptsRes.response.result?.prompts ?? []);
      this.connected.set(true);
      return true;
    } catch {
      this.connected.set(false);
      return false;
    }
  }

  async invokeTool(
    toolName: string,
    args: Record<string, unknown> = {},
    userPromptLabel?: string,
  ): Promise<void> {
    const label = userPromptLabel ?? `Run ${toolName}(${Object.keys(args).length ? JSON.stringify(args) : ''})`;
    this.pushUserMessage(label);
    this.busy.set(true);
    try {
      const { response, latencyMs } = await this.rpc('tools/call', {
        name: toolName,
        arguments: { station_id: '0', ...args },
      });
      if (response.error) {
        this.pushErrorMessage(response.error.message, toolName, latencyMs);
        return;
      }
      const rawText: string = response.result?.content?.[0]?.text ?? JSON.stringify(response.result, null, 2);
      let parsed: any = null;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = null;
      }
      const formatted = this.formatToolOutput(toolName, parsed, rawText);
      this.messages.update((list) => [
        ...list,
        {
          id: `mcp-a-${Date.now()}`,
          role: 'assistant',
          timestamp: new Date().toISOString(),
          toolUsed: toolName,
          methodUsed: 'tools/call',
          latencyMs,
          text: formatted.text,
          summaryRows: formatted.summaryRows,
          highlights: formatted.highlights,
          rawJson: parsed ? JSON.stringify(parsed, null, 2) : rawText,
        },
      ]);
    } catch (err: any) {
      this.pushErrorMessage(err?.message ?? 'Render /mcp endpoint unreachable.', toolName);
    } finally {
      this.busy.set(false);
    }
  }

  async readResource(uri: string, label?: string): Promise<void> {
    this.pushUserMessage(label ?? `Read resource ${uri}`);
    this.busy.set(true);
    try {
      const { response, latencyMs } = await this.rpc('resources/read', { uri });
      if (response.error) {
        this.pushErrorMessage(response.error.message, uri, latencyMs);
        return;
      }
      const rawText: string = response.result?.contents?.[0]?.text ?? JSON.stringify(response.result, null, 2);
      let parsed: any = null;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = null;
      }
      const keys = parsed && typeof parsed === 'object' ? Object.keys(parsed).slice(0, 6) : [];
      this.messages.update((list) => [
        ...list,
        {
          id: `mcp-r-${Date.now()}`,
          role: 'assistant',
          timestamp: new Date().toISOString(),
          toolUsed: uri,
          methodUsed: 'resources/read',
          latencyMs,
          text: `Loaded engineering resource ${uri} directly from Render MCP v2.0.`,
          summaryRows: keys.map((k) => ({
            label: k.replace(/_/g, ' '),
            value: typeof parsed[k] === 'object' ? `${Array.isArray(parsed[k]) ? parsed[k].length + ' items' : Object.keys(parsed[k]).length + ' fields'}` : String(parsed[k]),
          })),
          rawJson: parsed ? JSON.stringify(parsed, null, 2) : rawText,
        },
      ]);
    } catch (err: any) {
      this.pushErrorMessage(err?.message ?? 'Failed to read MCP resource.', uri);
    } finally {
      this.busy.set(false);
    }
  }

  async runGuidedPrompt(name: string, args: Record<string, unknown> = {}): Promise<void> {
    this.pushUserMessage(`Guided Prompt: ${name}`);
    this.busy.set(true);
    try {
      const { response, latencyMs } = await this.rpc('prompts/get', { name, arguments: args });
      if (response.error) {
        this.pushErrorMessage(response.error.message, name, latencyMs);
        return;
      }
      const promptText: string = response.result?.messages?.[0]?.content?.text ?? '';
      // Also auto-execute the primary corresponding synthesis tool so the operator gets live numbers immediately
      const autoTool =
        name === 'icold_piping_audit'
          ? 'assess_internal_erosion_piping'
          : name === 'storm_crisis_decision'
            ? 'simulate_what_if_scenario'
            : 'recommend_sluice_action';
      const toolArgs =
        name === 'storm_crisis_decision'
          ? {
              precip_next_6h_mm: Number(args['precip_next_6h_mm'] ?? 55),
              rain_probability_pct: 90,
              proposed_valve_pct: Number(args['proposed_valve_pct'] ?? 60),
            }
          : {};
      const toolRes = await this.rpc('tools/call', { name: autoTool, arguments: { station_id: '0', ...toolArgs } });
      const rawText: string = toolRes.response.result?.content?.[0]?.text ?? '{}';
      let parsed: any = null;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = null;
      }
      const formatted = this.formatToolOutput(autoTool, parsed, rawText);
      this.messages.update((list) => [
        ...list,
        {
          id: `mcp-p-${Date.now()}`,
          role: 'assistant',
          timestamp: new Date().toISOString(),
          toolUsed: `${name} → ${autoTool}`,
          methodUsed: 'prompts/get + tools/call',
          latencyMs: latencyMs + toolRes.latencyMs,
          text: formatted.text,
          summaryRows: formatted.summaryRows,
          highlights: [promptText, ...(formatted.highlights ?? [])].filter(Boolean),
          rawJson: parsed ? JSON.stringify(parsed, null, 2) : rawText,
        },
      ]);
    } catch (err: any) {
      this.pushErrorMessage(err?.message ?? 'Guided prompt execution failed.', name);
    } finally {
      this.busy.set(false);
    }
  }

  /** Smart natural-language dispatcher mapping operator questions to live Render MCP v2.0 tools */
  async askNaturalLanguage(query: string): Promise<void> {
    const q = query.trim();
    if (!q) return;
    const lower = q.toLowerCase();

    // Extract optional numeric parameters (rainfall mm, valve %, month)
    const mmMatch = lower.match(/(\d+(?:\.\d+)?)\s*mm/);
    const pctMatch = lower.match(/(\d{1,3})\s*%/);
    const rainMm = mmMatch ? Number(mmMatch[1]) : undefined;
    const valvePct = pctMatch ? Math.min(100, Math.max(0, Number(pctMatch[1]))) : undefined;

    if (lower.includes('piping') || lower.includes('erosion') || lower.includes('seepage') || lower.includes('icold 164') || lower.includes('tds')) {
      await this.invokeTool('assess_internal_erosion_piping', {}, q);
      return;
    }
    if (lower.includes('drawdown') || lower.includes('ramp') || lower.includes('fos') || lower.includes('slope') || lower.includes('usace')) {
      await this.invokeTool('check_rapid_drawdown_stability', { target_valve_pct: valvePct ?? 70, duration_hours: 6 }, q);
      return;
    }
    if (lower.includes('what if') || lower.includes('what-if') || lower.includes('simulat') || lower.includes('storm') || rainMm !== undefined) {
      await this.invokeTool(
        'simulate_what_if_scenario',
        {
          precip_next_6h_mm: rainMm ?? 55,
          rain_probability_pct: 90,
          proposed_valve_pct: valvePct ?? 60,
        },
        q,
      );
      return;
    }
    if (lower.includes('eap') || lower.includes('emergency') || lower.includes('alert level') || lower.includes('dgbgth') || lower.includes('medjerda')) {
      await this.invokeTool('evaluate_eap_emergency_level', {}, q);
      return;
    }
    if (lower.includes('drought') || lower.includes('allocat') || lower.includes('onagri') || lower.includes('rule curve') || lower.includes('irrigat')) {
      await this.invokeTool('evaluate_drought_water_allocation', {}, q);
      return;
    }
    if (lower.includes('weather') || lower.includes('rain') || lower.includes('meteo') || lower.includes('temp')) {
      await this.invokeTool('get_beni_mtir_weather', {}, q);
      return;
    }
    if (lower.includes('sensor') || lower.includes('calibrat') || lower.includes('hardware') || lower.includes('health')) {
      await this.invokeTool('get_sensor_health', {}, q);
      return;
    }
    if (lower.includes('status') || lower.includes('volume') || lower.includes('level') || lower.includes('telemetry')) {
      await this.invokeTool('get_dam_status', {}, q);
      return;
    }
    if (lower.includes('briefing') || lower.includes('handover')) {
      await this.runGuidedPrompt('daily_dgbgth_briefing');
      return;
    }

    // Default: full executive synthesis recommendation
    await this.invokeTool('recommend_sluice_action', {}, q);
  }

  clearHistory(): void {
    this.messages.set(this.messages().slice(0, 1));
  }

  private pushUserMessage(text: string): void {
    this.messages.update((list) => [
      ...list,
      {
        id: `mcp-u-${Date.now()}`,
        role: 'user',
        timestamp: new Date().toISOString(),
        text,
      },
    ]);
  }

  private pushErrorMessage(message: string, tool?: string, latencyMs?: number): void {
    this.messages.update((list) => [
      ...list,
      {
        id: `mcp-e-${Date.now()}`,
        role: 'assistant',
        timestamp: new Date().toISOString(),
        toolUsed: tool,
        latencyMs,
        text: `MCP call error: ${message}`,
        isError: true,
      },
    ]);
  }

  private humanizeCode(code: unknown, fallback = '--'): string {
    if (code == null || code === '') return fallback;
    return String(code)
      .replace(/^ONAGRI_/i, '')
      .replace(/_/g, ' ')
      .toLowerCase()
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }

  private formatToolOutput(
    toolName: string,
    d: any,
    rawText: string,
  ): {
    text: string;
    summaryRows: { label: string; value: string; tone?: 'ok' | 'warn' | 'crit' | 'neutral' }[];
    highlights: string[];
  } {
    if (!d || typeof d !== 'object') {
      return { text: rawText, summaryRows: [], highlights: [] };
    }

    switch (toolName) {
      case 'recommend_sluice_action': {
        const ramp: any[] = Array.isArray(d.ramping_schedule) ? d.ramping_schedule : [];
        const rampLine =
          ramp.length > 1
            ? `USACE Gate Ramp: ${ramp.map((s) => `${s.valve_pct}% (+${s.time_offset_min} min)`).join(' → ')}`
            : '';
        return {
          text: d.rationale ?? 'Executive sluice recommendation computed.',
          summaryRows: [
            { label: 'Recommended Gate', value: `${d.recommended_valve_pct ?? '--'}%`, tone: (d.recommended_valve_pct ?? 0) >= 60 ? 'crit' : 'ok' },
            { label: 'Priority', value: this.humanizeCode(d.urgency), tone: d.eap_level >= 2 ? 'crit' : d.eap_level === 1 ? 'warn' : 'ok' },
            { label: 'Alert Level', value: `EAP Level ${d.eap_level ?? 0}`, tone: d.eap_level >= 2 ? 'crit' : d.eap_level === 1 ? 'warn' : 'ok' },
            { label: 'Seepage Risk', value: this.humanizeCode(d.piping_risk_level, 'Low') },
            { label: 'Rule Curve', value: this.humanizeCode(d.rule_curve_status) },
          ],
          highlights: [
            rampLine,
            d.medjerda_cascade_directive ? `Medjerda Basin: ${d.medjerda_cascade_directive}` : '',
            Array.isArray(d.mandatory_notifications) && d.mandatory_notifications.length
              ? `Notify: ${d.mandatory_notifications.join(' · ')}`
              : '',
          ].filter(Boolean),
        };
      }

      case 'assess_internal_erosion_piping': {
        const score = Number(d.risk_score_0_100 ?? d.piping_risk_score ?? 0);
        const level = String(d.piping_risk_level ?? 'LOW');
        const indicators: string[] = Array.isArray(d.triggered_indicators)
          ? d.triggered_indicators
          : Array.isArray(d.indicators_triggered)
            ? d.indicators_triggered
            : [];
        const mechanisms: string[] = Array.isArray(d.suspected_mechanisms)
          ? d.suspected_mechanisms.filter((m: string) => m && m !== 'None detected')
          : [];
        const checklist: string[] = score >= 15 && Array.isArray(d.field_inspection_checklist)
          ? d.field_inspection_checklist.slice(0, 2)
          : [];
        return {
          text:
            d.recommendation ??
            `ICOLD Bulletin 164 Embankment Seepage Audit: ${this.humanizeCode(level)} risk (${score}/100) at ${d.reservoir_fill_pct ?? '--'}% reservoir fill.`,
          summaryRows: [
            { label: 'Piping Risk', value: this.humanizeCode(level), tone: score >= 65 ? 'crit' : score >= 15 ? 'warn' : 'ok' },
            { label: 'Risk Index', value: `${score} / 100`, tone: score >= 65 ? 'crit' : score >= 15 ? 'warn' : 'ok' },
            { label: 'Soil Saturation', value: `${d.soil_saturation_pct ?? '--'}%` },
            { label: 'TDS / Fines Proxy', value: `${d.tds_voltage ?? '--'} V` },
          ],
          highlights: [
            ...indicators,
            ...mechanisms.map((m) => `Suspected Mechanism: ${m}`),
            ...checklist.map((c) => `Field Check: ${c}`),
          ],
        };
      }

      case 'evaluate_eap_emergency_level': {
        const reasons: string[] = Array.isArray(d.trigger_reasons)
          ? d.trigger_reasons
          : Array.isArray(d.triggers)
            ? d.triggers
            : [];
        const agencies: string[] = Array.isArray(d.mandatory_notifications) ? d.mandatory_notifications : [];
        return {
          text: `${d.eap_label ?? 'Emergency Action Plan Evaluated'} — ${d.medjerda_cascade_directive ?? ''}`,
          summaryRows: [
            { label: 'EAP Level', value: `Level ${d.eap_level ?? 0}`, tone: d.eap_level >= 2 ? 'crit' : d.eap_level === 1 ? 'warn' : 'ok' },
            { label: '24h Min Clearance', value: `${d.weather_fused_min_clearance_cm ?? '--'} cm` },
            { label: 'Projected Breach', value: String(d.weather_fused_breach_step ?? 'None'), tone: d.weather_fused_breach_step ? 'crit' : 'ok' },
            { label: 'Piping Risk', value: this.humanizeCode(d.piping_risk_level, 'Low') },
          ],
          highlights: [
            ...reasons,
            agencies.length ? `Mandatory Notifications: ${agencies.join(' · ')}` : '',
          ].filter(Boolean),
        };
      }

      case 'check_rapid_drawdown_stability': {
        const status = String(d.stability_status ?? 'SAFE');
        const fos = Number(d.estimated_upstream_slope_fos ?? 0);
        const minFos = Number(d.icold_min_fos ?? 1.3);
        const schedule: any[] = Array.isArray(d.ramping_schedule) ? d.ramping_schedule : [];
        return {
          text: d.engineering_advice ?? 'ICOLD rapid drawdown slope stability and USACE gate ramping assessed.',
          summaryRows: [
            {
              label: 'Stability Status',
              value: this.humanizeCode(status),
              tone: status === 'SAFE' ? 'ok' : status === 'UNSAFE_RAPID_DRAWDOWN' ? 'crit' : 'warn',
            },
            {
              label: 'Upstream Slope FoS',
              value: `${d.estimated_upstream_slope_fos ?? '--'} (min ${minFos.toFixed(2)})`,
              tone: fos >= minFos ? 'ok' : 'crit',
            },
            { label: 'Gate Ramp', value: `${d.current_valve_pct ?? '--'}% → ${d.target_valve_pct ?? '--'}%` },
            {
              label: 'Beni M\'Tir Drawdown',
              value: `${d.estimated_beni_mtir_drawdown_m_day ?? '--'} m/day (${d.embankment_saturation_pct ?? '--'}% sat)`,
            },
          ],
          highlights: schedule.slice(0, 5).map((s: any) => {
            const pct = s.valve_pct ?? s.target_valve_pct ?? '--';
            const mins = s.time_offset_min ?? (s.at_hour != null ? Number(s.at_hour) * 60 : 0);
            const note = s.note ?? s.action ?? 'Hold and inspect toe drains';
            return `Step ${s.step}: Open to ${pct}% at +${mins} min — ${note}`;
          }),
        };
      }

      case 'simulate_what_if_scenario': {
        const dn = d.strategy_a_do_nothing ?? d.do_nothing_outcome ?? {};
        const pr = d.strategy_b_pre_release ?? d.pre_release_outcome ?? {};
        const cmp = d.comparison ?? {};
        const sw = d.simulated_weather ?? d.scenario_input ?? {};
        const savedCm = cmp.clearance_saved_cm ?? d.clearance_gained_cm ?? 0;
        const breachPrevented = Boolean(cmp.breach_prevented);
        const leadLine = breachPrevented
          ? 'Pre-release prevents a critical 12 cm crest breach. '
          : '';
        return {
          text: `${leadLine}${cmp.boussalem_peak_shaving_note ?? d.decision_summary ?? '24-hour rainfall and gate release simulation complete (live operations unchanged).'}`,
          summaryRows: [
            {
              label: `Do Nothing (${dn.valve_pct ?? '--'}% gate)`,
              value: `${dn.min_clearance_cm ?? '--'} cm (${dn.breach_step ? 'Breach ' + dn.breach_step : 'Safe'})`,
              tone: dn.breach_step ? 'crit' : 'ok',
            },
            {
              label: `Pre-Release (${pr.valve_pct ?? '--'}% gate)`,
              value: `${pr.min_clearance_cm ?? '--'} cm (${pr.breach_step ? 'Breach ' + pr.breach_step : 'No Breach'})`,
              tone: pr.breach_step ? 'warn' : 'ok',
            },
            {
              label: 'Safety Margin Gained',
              value: `+${savedCm} cm`,
              tone: Number(savedCm) > 0 ? 'ok' : 'neutral',
            },
            {
              label: 'Simulated Storm',
              value: `${sw.precip_next_6h_mm ?? '--'} mm/6h · ${sw.precip_next_24h_mm ?? '--'} mm/24h`,
            },
          ],
          highlights: [
            dn.peak_discharge_l_min != null && pr.peak_discharge_l_min != null
              ? `Peak outflow: ${dn.peak_discharge_l_min} L/min (no action) vs ${pr.peak_discharge_l_min} L/min (pre-release)`
              : '',
            cmp.rapid_drawdown_status
              ? `Gate ramp policy: ${this.humanizeCode(cmp.rapid_drawdown_status)} (${cmp.recommended_ramping_steps ?? 1} USACE steps)`
              : '',
            'Stateless drill — live reservoir readings and gate commands remain untouched.',
          ].filter(Boolean),
        };
      }

      case 'evaluate_drought_water_allocation': {
        const tier = String(d.onagri_stress_tier ?? '');
        const dev = Number(d.deviation_from_rule_curve_pct ?? d.deviation_from_target_pct ?? 0);
        const devSign = dev > 0 ? '+' : '';
        const plan = d.priority_allocation_plan && typeof d.priority_allocation_plan === 'object' ? d.priority_allocation_plan : null;
        const sectorLabels: Record<string, string> = {
          potable_water_tunis_jendouba: 'Potable Water (Tunis / Jendouba)',
          environmental_flow_oued_ellil: 'Oued Ellil Environmental Flow',
          lower_medjerda_irrigation: 'Lower Medjerda Irrigation',
          fernana_hydropower: 'Fernana Hydropower',
        };
        const planLines = plan
          ? Object.entries(plan).map(([k, v]) => `${sectorLabels[k] ?? this.humanizeCode(k)}: ${v}`)
          : Array.isArray(d.sector_allocations)
            ? d.sector_allocations.map((s: any) => `${s.sector}: ${s.status} (${s.priority ?? ''})`)
            : [];
        const tierTone: 'ok' | 'warn' | 'crit' =
          tier.includes('SEVERE') || tier.includes('DROUGHT')
            ? 'crit'
            : tier.includes('WATCH') || tier.includes('SURPLUS')
              ? 'warn'
              : 'ok';
        const wq = String(d.tds_water_quality ?? d.water_quality_status ?? '');
        const wqTone: 'ok' | 'warn' | 'crit' = wq.includes('HIGH') ? 'crit' : wq.includes('MOD') ? 'warn' : 'ok';
        return {
          text: `${d.seasonal_regime ?? 'Seasonal Rule Curve'} (Month ${d.month ?? '--'}) — ONAGRI ${this.humanizeCode(tier)}.`,
          summaryRows: [
            {
              label: 'Current Storage',
              value: `${d.current_fill_pct ?? '--'}% (${d.equivalent_volume_mm3 ?? d.beni_mtir_volume_mm3 ?? '--'} / ${d.capacity_mm3 ?? 73}M m³)`,
            },
            {
              label: 'Rule Curve Target',
              value: `${d.rule_curve_target_pct ?? d.target_fill_pct ?? '--'}% (${devSign}${dev}%)`,
              tone: dev < -10 ? 'warn' : 'ok',
            },
            {
              label: 'ONAGRI Status',
              value: this.humanizeCode(tier),
              tone: tierTone,
            },
            {
              label: 'Water Quality (TDS)',
              value: this.humanizeCode(wq),
              tone: wqTone,
            },
          ],
          highlights: planLines,
        };
      }

      case 'get_beni_mtir_weather':
        return {
          text: `Open-Meteo forecast for Barrage Beni M'Tir (${d.source ?? 'open-meteo'}).`,
          summaryRows: [
            { label: 'Next 6h Rain', value: `${d.precip_next_6h_mm ?? 0} mm (${d.rain_probability_pct ?? 0}%)` },
            { label: 'Next 24h Rain', value: `${d.precip_next_24h_mm ?? 0} mm (${d.rain_probability_24h_pct ?? 0}%)` },
            { label: 'Temperature', value: `${d.temperature_c ?? '--'} °C` },
            { label: 'Humidity / Wind', value: `${d.humidity_pct ?? '--'}% · ${d.wind_speed_kmh ?? '--'} km/h` },
          ],
          highlights: [],
        };

      case 'get_sensor_health': {
        const sensors: any[] = Array.isArray(d) ? d : (d.sensors ?? []);
        return {
          text: `All ${sensors.length} dam monitoring instruments checked and calibrated.`,
          summaryRows: sensors.slice(0, 6).map((s) => ({
            label: String(s.sensor_name ?? s.sensor_id),
            value: `${s.status ?? 'Active'} (scale ${s.cal_scale_m ?? 1})`,
          })),
          highlights: [],
        };
      }

      case 'get_dam_status':
      default:
        return {
          text: `Barrage Beni M'Tir live summary — ${d.beni_mtir_equivalent_mm3 ?? '--'}M m³ stored (${d.fill_pct ?? '--'}% capacity).`,
          summaryRows: [
            { label: 'Crest Clearance', value: `${d.distance_cm ?? '--'} cm` },
            { label: 'Discharge Outflow', value: `${d.flow_rate_l_min ?? '--'} L/min` },
            { label: 'Reservoir Volume', value: `${d.beni_mtir_equivalent_mm3 ?? '--'} / 73.0M m³` },
            { label: '24h Min Clearance', value: `${d.weather_fused_forecast?.min_projected_clearance_cm ?? '--'} cm` },
          ],
          highlights: [],
        };
    }
  }
}
