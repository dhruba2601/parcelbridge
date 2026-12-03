'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Activity, Briefcase, KeyRound, Layers, Webhook } from 'lucide-react';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { Card } from '@/components/ui/Primitives';
import { apiRequest } from '@/services/api';
import { useAuth } from '@/hooks/useAuth';

interface PartnerApp {
  id: string;
  company_name: string;
  partner_type: string;
  status: string;
  monthly_parcel_volume: number;
  created_at: string;
}

interface CourierPartnerConfig {
  id: string;
  name: string;
  code: string;
  integration_status: string;
  api_key_prefix: string | null;
  allowed_platforms: string[];
  allowed_events: string[];
  is_active: boolean;
  rotated_at: string | null;
  revoked_at: string | null;
}

interface IntegrationEventItem {
  id: string;
  partner_id: string;
  idempotency_key: string;
  source_type: string;
  platform: string;
  event_type: string;
  external_tracking_id: string;
  status: 'processing' | 'processed' | 'failed';
  attempts: number;
  error_message: string | null;
  created_at: string;
}

interface PlatformOption {
  platformCode: string;
  displayName: string;
  isSimulated: boolean;
  label: string;
}

export default function PartnerDashboardPage() {
  const { token } = useAuth();
  const [apps, setApps] = useState<PartnerApp[]>([]);
  const [partners, setPartners] = useState<CourierPartnerConfig[]>([]);
  const [events, setEvents] = useState<IntegrationEventItem[]>([]);
  const [platforms, setPlatforms] = useState<PlatformOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const loadPartnerData = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError('');
    try {
      const [appRes, partnerRes, eventRes, platformRes] = await Promise.all([
        apiRequest<{ applications: PartnerApp[] }>('/partners/applications', { token }),
        apiRequest<{ partners: CourierPartnerConfig[] }>('/integrations/partners', { token }),
        apiRequest<{ events: IntegrationEventItem[] }>('/integrations/events', { token }),
        apiRequest<{ platforms: PlatformOption[] }>('/integrations/platforms', { token }),
      ]);
      setApps(appRes.applications);
      setPartners(partnerRes.partners);
      setEvents(eventRes.events);
      setPlatforms(platformRes.platforms);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load partner integration data');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    loadPartnerData();
  }, [loadPartnerData]);

  return (
    <DashboardShell
      title="Business & Logistics Partner Portal"
      subtitle="Review integration credentials status, simulated platform adapters, webhook specifications, and event logs"
    >
      {error && (
        <div className="mb-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-800">
          {error}
        </div>
      )}

      {loading && (
        <Card className="mb-6 p-5 text-sm text-slate-500">Loading partner integration status...</Card>
      )}

      {/* Partner Configuration & Integration Status */}
      <div className="grid gap-6 lg:grid-cols-2 mb-6">
        <Card className="p-6">
          <h2 className="flex items-center gap-2 text-base font-semibold text-[#0a192f]">
            <KeyRound className="h-4 w-4 text-cyan-600" />
            Partner Integration Configuration
          </h2>
          <div className="mt-4 space-y-3">
            {partners.length === 0 ? (
              <p className="text-xs text-slate-500">
                No active integration credentials provisioned yet. Once approved, your partner code and API key prefix will appear here.
              </p>
            ) : (
              partners.map((p) => (
                <div key={p.id} className="rounded-lg border border-slate-200 p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm font-semibold text-[#0a192f]">{p.name}</p>
                      <p className="text-xs text-slate-500">
                        Code: <code className="bg-slate-100 px-1 rounded">{p.code}</code> • Key Prefix:{' '}
                        <code className="bg-slate-100 px-1 rounded">{p.api_key_prefix || 'Not issued'}</code>
                      </p>
                    </div>
                    <span
                      className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                        p.revoked_at
                          ? 'bg-red-50 text-red-700'
                          : p.integration_status === 'active'
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-cyan-50 text-cyan-800'
                      }`}
                    >
                      {p.revoked_at ? 'revoked' : p.integration_status}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600">
                    Platforms: {p.allowed_platforms.join(', ')} • Events: {p.allowed_events.join(', ')}
                  </p>
                  {p.rotated_at && (
                    <p className="text-[11px] text-slate-400">Last rotated: {new Date(p.rotated_at).toLocaleString()}</p>
                  )}
                </div>
              ))
            )}
          </div>
        </Card>

        <Card className="p-6">
          <h2 className="flex items-center gap-2 text-base font-semibold text-[#0a192f]">
            <Layers className="h-4 w-4 text-cyan-600" />
            Platform Adapters (SIMULATED / MOCK)
          </h2>
          <p className="mt-1 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5">
            All marketplace adapters below are SIMULATED / MOCK schema normalizers for sandbox testing — not live official marketplace connections.
          </p>
          <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {platforms.map((pl) => (
              <div key={pl.platformCode} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5">
                <p className="text-xs font-semibold text-[#0a192f]">{pl.displayName}</p>
                <p className="text-[11px] text-slate-500">
                  platform: <code>{pl.platformCode}</code> • {pl.label}
                </p>
              </div>
            ))}
          </div>
        </Card>
      </div>

      {/* Integration Events Table */}
      <Card className="p-6 mb-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-base font-semibold text-[#0a192f]">
            <Activity className="h-4 w-4 text-cyan-600" />
            Integration & Webhook Events ({events.length})
          </h2>
          <span className="text-[11px] font-medium text-slate-500">
            Processed intake & gate-arrival events automatically trigger resident lifecycle notifications (OTP & PII redacted)
          </span>
        </div>
        <div className="mt-4 overflow-x-auto">
          {events.length === 0 ? (
            <p className="text-xs text-slate-500">No intake or webhook events recorded yet.</p>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500 uppercase">
                <tr>
                  <th className="px-3 py-2">Source / Event</th>
                  <th className="px-3 py-2">Platform / Tracking</th>
                  <th className="px-3 py-2">Idempotency Key</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Attempts</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {events.map((ev) => (
                  <tr key={ev.id}>
                    <td className="px-3 py-2.5 font-medium text-slate-800">
                      {ev.source_type}: {ev.event_type}
                    </td>
                    <td className="px-3 py-2.5 text-slate-600">
                      {ev.platform} • {ev.external_tracking_id}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[11px] text-slate-500">{ev.idempotency_key}</td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          ev.status === 'processed'
                            ? 'bg-emerald-50 text-emerald-700'
                            : ev.status === 'failed'
                              ? 'bg-red-50 text-red-700'
                              : 'bg-amber-50 text-amber-700'
                        }`}
                      >
                        {ev.status}
                      </span>
                      {ev.error_message && <div className="text-[11px] text-red-600 mt-0.5">{ev.error_message}</div>}
                    </td>
                    <td className="px-3 py-2.5 text-slate-600">{ev.attempts}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-6">
          <h2 className="flex items-center gap-2 text-base font-semibold text-[#0a192f]">
            <Briefcase className="h-4 w-4 text-cyan-600" />
            Partnership Applications
          </h2>
          <div className="mt-4 space-y-3">
            {apps.map((a) => (
              <div key={a.id} className="rounded-lg border border-slate-200 p-4 flex items-center justify-between">
                <div>
                  <p className="text-sm font-semibold text-[#0a192f]">{a.company_name}</p>
                  <p className="text-xs text-slate-500">
                    {a.partner_type} • {a.monthly_parcel_volume.toLocaleString()} parcels/mo
                  </p>
                </div>
                <span className="rounded-full bg-cyan-50 px-2.5 py-1 text-xs font-semibold text-cyan-800">
                  {a.status}
                </span>
              </div>
            ))}
          </div>
          <div className="mt-4">
            <Link href="/partnership" className="text-xs font-semibold text-cyan-700 hover:underline">
              + Submit new partnership enquiry
            </Link>
          </div>
        </Card>

        <Card className="p-6">
          <h2 className="flex items-center gap-2 text-base font-semibold text-[#0a192f]">
            <Webhook className="h-4 w-4 text-cyan-600" />
            Universal Intake & Webhook Specification
          </h2>
          <p className="mt-2 text-xs text-slate-600 leading-relaxed">
            Submit parcels via <code className="bg-slate-100 px-1 rounded">POST /api/v1/integrations/parcels/intake</code> (API key + <code className="bg-slate-100 px-1 rounded">Idempotency-Key</code>) and lifecycle events via <code className="bg-slate-100 px-1 rounded">POST /api/v1/webhooks/courier-event</code> with per-partner HMAC-SHA256 signatures.
          </p>
          <pre className="mt-4 overflow-x-auto rounded-lg bg-[#0a192f] p-4 text-[11px] text-cyan-200">
{`Webhook Headers:
  X-Partner-Code: PARTNER_CODE
  X-ParcelBridge-Timestamp: <unix-epoch-seconds>
  X-ParcelBridge-Signature: sha256=<hmac_sha256(ts + "." + body)>
  X-Idempotency-Key: <unique-event-id>

Webhook Payload:
  {
    "partnerCode": "PARTNER_CODE",
    "externalTrackingId": "AWB-123456",
    "eventType": "parcel.arrived_at_gate",
    "occurredAt": "2026-12-03T10:00:00Z"
  }`}
          </pre>
        </Card>
      </div>
    </DashboardShell>
  );
}
