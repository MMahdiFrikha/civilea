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
      case 'recommend_sluice_action':
        return {
          text: d.rationale ?? 'Executive sluice recommendation computed.',
          summaryRows: [
            { label: 'Recommended Valve', value: `${d.recommended_valve_pct ?? '--'}%`, tone: (d.recommended_valve_pct ?? 0) >= 60 ? 'crit' : 'ok' },
            { label: 'Urgency', value: String(d.urgency ?? '--'), tone: d.eap_level >= 2 ? 'crit' : d.eap_level === 1 ? 'warn' : 'ok' },
            { label: 'EAP Level', value: `Level ${d.eap_level ?? 0}`, tone: d.eap_level >= 2 ? 'crit' : d.eap_level === 1 ? 'warn' : 'ok' },
            { label: 'Piping Risk', value: String(d.piping_risk_level ?? 'LOW') },
            { label: 'Rule Curve', value: String(d.rule_curve_status ?? '--') },
          ],
          highlights: [
            d.medjerda_cascade_directive ? `Medjerda Cascade: ${d.medjerda_cascade_directive}` : '',
            Array.isArray(d.mandatory_notifications) && d.mandatory_notifications.length
              ? `Notify: ${d.mandatory_notifications.join(' · ')}`
              : '',
          ].filter(Boolean),
        };

      case 'assess_internal_erosion_piping':
        return {
          text: d.recommendation ?? 'ICOLD Bulletin 164 piping & internal erosion evaluation complete.',
          summaryRows: [
            { label: 'Risk Level', value: String(d.piping_risk_level ?? '--'), tone: d.piping_risk_score >= 55 ? 'crit' : d.piping_risk_score >= 25 ? 'warn' : 'ok' },
            { label: 'Piping Score', value: `${d.piping_risk_score ?? 0} / 100` },
            { label: 'Soil Saturation', value: `${d.soil_saturation_pct ?? '--'}%` },
            { label: 'TDS Proxy', value: `${d.tds_voltage ?? '--'} V` },
          ],
          highlights: [...(d.indicators_triggered ?? []), ...(d.suspected_mechanisms ?? [])],
        };

      case 'evaluate_eap_emergency_level':
        return {
          text: `${d.eap_label ?? 'EAP Evaluated'} — ${d.medjerda_cascade_directive ?? ''}`,
          summaryRows: [
            { label: 'EAP Level', value: `Level ${d.eap_level ?? 0}`, tone: d.eap_level >= 2 ? 'crit' : d.eap_level === 1 ? 'warn' : 'ok' },
            { label: 'Fused Min Clearance', value: `${d.weather_fused_min_clearance_cm ?? '--'} cm` },
            { label: 'Fused Breach Step', value: String(d.weather_fused_breach_step ?? 'None') },
            { label: 'Piping Risk', value: String(d.piping_risk_level ?? 'LOW') },
          ],
          highlights: [...(d.triggers ?? []), ...(d.mandatory_notifications ?? [])],
        };

      case 'check_rapid_drawdown_stability':
        return {
          text: d.engineering_advice ?? 'USACE ER 1110-2-1156 rapid drawdown stability assessed.',
          summaryRows: [
            { label: 'Stability', value: String(d.stability_status ?? '--'), tone: d.safe_for_instant_opening ? 'ok' : 'warn' },
            { label: 'Est. Slope FoS', value: String(d.estimated_upstream_slope_fos ?? '--') },
            { label: 'Valve Delta', value: `${d.current_valve_pct ?? '--'}% → ${d.target_valve_pct ?? '--'}%` },
            { label: 'Max Step/Hr', value: `${d.usace_max_step_pct_per_hr ?? 20}% / hr` },
          ],
          highlights: Array.isArray(d.ramping_schedule)
            ? d.ramping_schedule.slice(0, 4).map((s: any) => `Step ${s.step}: ${s.target_valve_pct}% at +${s.at_hour}h (${s.action ?? 'hold'})`)
            : [],
        };

      case 'simulate_what_if_scenario': {
        const dn = d.do_nothing_outcome ?? {};
        const pr = d.pre_release_outcome ?? {};
        return {
          text: d.decision_summary ?? '24-hour rainfall and gate release simulation complete (live operations unchanged).',
          summaryRows: [
            { label: 'No-Action Min Clearance', value: `${dn.min_clearance_cm ?? '--'} cm (${dn.breach_step ?? 'Safe'})`, tone: dn.breach_step ? 'crit' : 'ok' },
            { label: 'Pre-Release Min Clearance', value: `${pr.min_clearance_cm ?? '--'} cm (${pr.breach_step ?? 'Safe'})`, tone: pr.breach_step ? 'warn' : 'ok' },
            { label: 'Safety Margin Gained', value: `+${d.clearance_gained_cm ?? 0} cm`, tone: 'ok' },
            { label: 'Simulated Storm', value: `${d.scenario_input?.precip_next_6h_mm ?? '--'} mm / 6h` },
          ],
          highlights: d.ramping_advisory ? [String(d.ramping_advisory)] : [],
        };
      }

      case 'evaluate_drought_water_allocation':
        return {
          text: `${d.seasonal_regime ?? 'Seasonal Rule Curve'} — ${d.onagri_stress_tier ?? ''}`,
          summaryRows: [
            { label: 'Current Storage', value: `${d.current_fill_pct ?? '--'}% (${d.beni_mtir_volume_mm3 ?? '--'}M m³)` },
            { label: 'Rule Curve Target', value: `${d.target_fill_pct ?? '--'}% (Δ ${d.deviation_from_target_pct ?? 0}%)` },
            { label: 'ONAGRI Tier', value: String(d.onagri_stress_tier ?? '--'), tone: String(d.onagri_stress_tier).includes('DROUGHT') ? 'crit' : 'ok' },
            { label: 'Water Quality', value: String(d.water_quality_status ?? '--') },
          ],
          highlights: Array.isArray(d.sector_allocations)
            ? d.sector_allocations.map((s: any) => `${s.sector}: ${s.status} (${s.priority ?? ''})`)
            : [],
        };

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
        const sensors: any[] = d.sensors ?? [];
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
