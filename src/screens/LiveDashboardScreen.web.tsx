// src/screens/LiveDashboardScreen.web.tsx
//
// Web build of /live-dashboard (Metro picks this file over
// LiveDashboardScreen.tsx on web). Opened in a new tab by the admin
// overview's Live Dashboard button; same origin, so the admin is already
// signed in. Rendered with plain React DOM — see src/liveDashboard/.
// Admins only: other accounts never start the Firestore listeners.

import React, { useState } from 'react';
import { useAuthStore } from '../stores/authStore';
import { LiveFilter, useLiveWeekData } from '../liveDashboard/useLiveWeekData';
import LiveDashboardView from '../liveDashboard/LiveDashboardView';

// The TV keeps its plant / workshop choice across reloads.
const FILTER_KEY = 'liveDashboard.filter';

function loadFilter(): LiveFilter {
  try {
    const f = JSON.parse(window.localStorage.getItem(FILTER_KEY) ?? 'null');
    return { plant: typeof f?.plant === 'string' ? f.plant : null, workshop: typeof f?.workshop === 'string' ? f.workshop : null };
  } catch {
    return { plant: null, workshop: null };
  }
}

function AdminLiveDashboard() {
  const [filter, setFilter] = useState<LiveFilter>(loadFilter);
  const data = useLiveWeekData(filter);
  const changeFilter = (f: LiveFilter) => {
    setFilter(f);
    try { window.localStorage.setItem(FILTER_KEY, JSON.stringify(f)); } catch {}
  };
  return <LiveDashboardView data={data} filter={filter} onFilterChange={changeFilter} />;
}

export default function LiveDashboardScreen() {
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin');
  if (!isAdmin) return <LiveDashboardView data={null} deniedMessage="The Live Dashboard is available to admin accounts." />;
  return <AdminLiveDashboard />;
}
