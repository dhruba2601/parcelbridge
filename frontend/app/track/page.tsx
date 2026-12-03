'use client';

import { useState } from 'react';
import { Search } from 'lucide-react';
import { Navbar } from '@/components/layout/Navbar';
import { Footer } from '@/components/layout/Footer';
import { Button, Card, Input } from '@/components/ui/Primitives';
import { StatusBadge } from '@/components/parcels/StatusBadge';
import { apiRequest } from '@/services/api';

interface TrackingResult {
  currentStatus: string;
  lastUpdatedAt: string;
}

export default function TrackPage() {
  const [trackingId, setTrackingId] = useState('DEMO-AMZ-884120');
  const [result, setResult] = useState<TrackingResult | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleTrack(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    setResult(null);
    try {
      const data = await apiRequest<{ tracking: TrackingResult }>(`/parcels/track/${encodeURIComponent(trackingId.trim())}`);
      setResult(data.tracking);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Tracking lookup failed');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />
      <main className="mx-auto max-w-3xl flex-1 px-4 py-14 sm:px-6 w-full">
        <h1 className="text-3xl font-bold text-[#0a192f]">Track Your Parcel</h1>
        <p className="mt-2 text-sm text-slate-600">
          Enter an external courier tracking ID (e.g. <code className="rounded bg-slate-200 px-1.5 py-0.5 text-xs">DEMO-AMZ-884120</code>) or internal PARCELBRIDGE code.
        </p>

        <form onSubmit={handleTrack} className="mt-6 flex gap-3">
          <div className="flex-1">
            <Input
              placeholder="Enter tracking ID..."
              value={trackingId}
              onChange={(e) => setTrackingId(e.target.value)}
              required
            />
          </div>
          <Button type="submit" disabled={loading}>
            <Search className="h-4 w-4" />
            {loading ? 'Searching...' : 'Track'}
          </Button>
        </form>

        {error && <p className="mt-4 text-sm text-rose-600">{error}</p>}

        {result && (
          <Card className="mt-8 p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-bold text-[#0a192f]">Current Parcel Status</h2>
                <p className="mt-1 text-xs text-slate-500">
                  Last updated: {new Date(result.lastUpdatedAt).toLocaleString()}
                </p>
              </div>
              <StatusBadge status={result.currentStatus} />
            </div>
            <p className="text-xs text-slate-500 border-t border-slate-100 pt-3">
              For full delivery timeline, hub location, and OTP alerts, please sign in to your resident dashboard.
            </p>
          </Card>
        )}
      </main>
      <Footer />
    </div>
  );
}
