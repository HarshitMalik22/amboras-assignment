'use client';
// hooks/useRealtimeEvents.ts
// Manages Socket.io connection for real-time activity feed and live visitor count.

import { useEffect, useRef, useState, useCallback } from 'react';
import type { RecentEvent } from '@/lib/api';

const WS_URL = process.env.NEXT_PUBLIC_WS_URL || 'http://localhost:4000';
const MAX_FEED_ITEMS = 50;

interface UseRealtimeEventsOptions {
  storeId: string;
  token: string;
  enabled?: boolean;
}

export function useRealtimeEvents({ storeId, token, enabled = true }: UseRealtimeEventsOptions) {
  const [events, setEvents] = useState<RecentEvent[]>([]);
  const [liveVisitors, setLiveVisitors] = useState<number>(0);
  const [connected, setConnected] = useState(false);
  const socketRef = useRef<any>(null);

  const prependEvent = useCallback((event: RecentEvent) => {
    setEvents((prev) => [event, ...prev].slice(0, MAX_FEED_ITEMS));
  }, []);

  useEffect(() => {
    if (!enabled || !storeId || !token) return;

    let socket: any;
    import('socket.io-client').then(({ io }) => {
      socket = io(`${WS_URL}/analytics`, {
        path: '/socket.io',
        transports: ['websocket', 'polling'],
        auth: { token },
      });
      socketRef.current = socket;

      socket.on('connect', () => {
        setConnected(true);
        socket.emit('subscribe_store', { store_id: storeId });
      });

      socket.on('disconnect', () => {
        setConnected(false);
      });

      socket.on('new_event', (event: any) => {
        prependEvent({
          ...event,
          created_at: event.created_at || event.timestamp || new Date().toISOString(),
        });
      });

      socket.on('live_visitors', ({ count }: { count: number }) => {
        setLiveVisitors(count);
      });
    });

    return () => {
      socket?.disconnect();
      socketRef.current = null;
    };
  }, [storeId, token, enabled, prependEvent]);

  return { events, liveVisitors, connected };
}
