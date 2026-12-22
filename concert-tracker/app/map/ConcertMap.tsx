'use client';

import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet.markercluster';
import { MapConcert } from '@/app/types/map';
import { concertDay } from '@/lib/concertDates';
import { getUserColor } from '@/app/lib/mapColors';
import { statusSvg } from '@/app/components/ConcertStatus';
import { isSaved, peopleByStatus, strongestStatus, type ConcertStatus } from '@/lib/concertStatus';

// Leaflet takes markers as HTML text, so their icons are drawn here (lucide's Music and Flame).
const NOTE = 'M21 16V3a1 1 0 0 0-1.28-.96l-10 2.917a1 1 0 0 0-.72.96V19M15 16a3 3 0 1 0 6 0a3 3 0 1 0-6 0M3 19a3 3 0 1 0 6 0a3 3 0 1 0-6 0';
const FLAME = 'M12 3q1 4 4 6.5t3 5.5a1 1 0 0 1-14 0 5 5 0 0 1 1-3 1 1 0 0 0 5 0c0-2-1.5-3-1.5-5q0-2 2.5-4';
const svgIcon = (d: string, color: string, size: number) =>
  `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" style="display: block"><path d="${d}"/></svg>`;

/** Text into the popup's HTML string. */
const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

// Fix for default marker icons in Next.js
delete (L.Icon.Default.prototype as any)._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-icon-2x.png',
  iconUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-icon.png',
  shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-shadow.png',
});

interface ConcertMapProps {
  concerts: MapConcert[];
  currentUserId: number;
  selectedFriendIds: number[];
  onMarkerClick?: (concertIds: number[]) => void;
  onViewportChange?: (visibleConcertIds: number[]) => void;
  sidebarMinimized?: boolean;
  triggerViewportUpdate?: number;
}

/** A friend's dot on a marker or a cluster, as in the legend: solid is going, a ring is interested. */
const friendDot = (color: string, status: ConcertStatus) => `<div style="
  box-sizing: border-box;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background-color: ${status === 'GOING' ? color : 'white'};
  border: ${status === 'GOING' ? '1px solid white' : `2.5px solid ${color}`};
"></div>`;

export default function ConcertMap({ concerts, currentUserId, selectedFriendIds, onMarkerClick, onViewportChange, sidebarMinimized, triggerViewportUpdate }: ConcertMapProps) {
  const mapRef = useRef<L.Map | null>(null);
  const markersLayerRef = useRef<L.MarkerClusterGroup | null>(null);

  // Store current values in refs so iconCreateFunction can access them
  const currentUserIdRef = useRef(currentUserId);
  const selectedFriendIdsRef = useRef(selectedFriendIds);
  const concertsRef = useRef(concerts);
  const onViewportChangeRef = useRef(onViewportChange);
  
  // Track if this is the initial load to only fit bounds once
  const hasInitializedBoundsRef = useRef(false);
  
  useEffect(() => {
    currentUserIdRef.current = currentUserId;
    selectedFriendIdsRef.current = selectedFriendIds;
    concertsRef.current = concerts;
    onViewportChangeRef.current = onViewportChange;
  }, [currentUserId, selectedFriendIds, concerts, onViewportChange]);

  // Initialize map AND cluster layer together (only once)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (mapRef.current) return; // Already initialized

    console.log('🗺️ Initializing map and cluster layer...');

    // Create map centered on Europe
    const map = L.map('concert-map').setView([48.8566, 2.3522], 5);

    // Add OpenStreetMap tiles
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '© OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    // Clear selection when clicking on the map (not on a marker)
    map.on('click', () => {
      if (onMarkerClick) {
        onMarkerClick([]);
      }
    });

    // Track viewport changes only when user releases the map
    const updateVisibleConcerts = () => {
      const currentOnViewportChange = onViewportChangeRef.current;
      if (!currentOnViewportChange) return;
      
      try {
        const bounds = map.getBounds();
        const visibleIds: number[] = [];
        
        // Use ref to get current concerts array
        const currentConcerts = concertsRef.current;
        
        // Check which concerts are in the current viewport
        currentConcerts.forEach(concert => {
          if (concert.coordinates) {
            const { lat, lng } = concert.coordinates;
            if (bounds.contains([lat, lng])) {
              visibleIds.push(concert.id);
            }
          }
        });
        
        currentOnViewportChange(visibleIds);
      } catch (error) {
        // Map not fully initialized yet, skip this update
        console.log('Map not ready for viewport calculation');
      }
    };

    // Update visible concerts only when drag ends or zoom ends
    map.on('dragend', updateVisibleConcerts);  // Fires when user releases mouse after dragging
    map.on('zoomend', updateVisibleConcerts);  // Fires when zoom animation completes
    
    // Initial update after map is fully loaded
    map.whenReady(() => {
      updateVisibleConcerts();
    });

    mapRef.current = map;

    // Create marker cluster group with custom icon
    const markers = L.markerClusterGroup({
      chunkedLoading: true,
      spiderfyOnMaxZoom: true,
      showCoverageOnHover: false,
      zoomToBoundsOnClick: true,
      maxClusterRadius: 50,
      iconCreateFunction: (cluster) => {
        const childMarkers = cluster.getAllChildMarkers();
        const concerts = childMarkers.map((m: any) => m.options.concertData as MapConcert);
        
        // Collect all unique user IDs from concerts in this cluster
        const userIds = new Set<number>();
        concerts.forEach(concert => {
          concert.userInteractions.forEach(ui => userIds.add(ui.userId));
        });
        
        const userIdArray = Array.from(userIds);
        const hasCurrentUser = userIdArray.includes(currentUserIdRef.current);
        const friendIds = userIdArray.filter(id => id !== currentUserIdRef.current && selectedFriendIdsRef.current.includes(id));
        
        // Base color: current user's color if present, otherwise first friend's color
        const baseColor = hasCurrentUser 
          ? getUserColor(currentUserIdRef.current, currentUserIdRef.current, selectedFriendIdsRef.current)
          : getUserColor(friendIds[0] || currentUserIdRef.current, currentUserIdRef.current, selectedFriendIdsRef.current);
        
        // Build friend badge dots ONLY if current user has concerts AND friends are present
        let friendBadge = '';
        if (hasCurrentUser && friendIds.length > 0) {
          const dots = friendIds.slice(0, 3).map(id => friendDot(
            getUserColor(id, currentUserIdRef.current, selectedFriendIdsRef.current),
            strongestStatus(concerts.flatMap(c => c.userInteractions.filter(ui => ui.userId === id).map(ui => ui.status)))
          )).join('');
          
          friendBadge = `
            <div style="
              position: absolute;
              top: -2px;
              right: -2px;
              display: flex;
              gap: 1px;
              background: rgba(0,0,0,0.55);
              padding: 2px;
              border-radius: 10px;
            ">
              ${dots}
            </div>
          `;
        }
        
        const count = childMarkers.length;
        
        return L.divIcon({
          html: `
            <div style="
              background-color: ${baseColor};
              width: 40px;
              height: 40px;
              border-radius: 50%;
              border: 3px solid white;
              box-shadow: 0 2px 8px rgba(0,0,0,0.3);
              display: flex;
              align-items: center;
              justify-content: center;
              font-weight: bold;
              font-size: 14px;
              color: white;
              text-shadow: 0 1px 2px rgba(0,0,0,0.3);
              position: relative;
            ">
              ${count}
              ${friendBadge}
            </div>
          `,
          className: 'custom-cluster-icon',
          iconSize: L.point(40, 40),
        });
      },
    });

    markersLayerRef.current = markers;
    map.addLayer(markers);

    console.log('✅ Map and cluster layer initialized');

    return () => {
      map.remove();
      mapRef.current = null;
      markersLayerRef.current = null;
    };
  }, []); // Only create once on mount

  // Track markers by concert ID for diffing
  const markerMapRef = useRef<Map<number, L.Marker>>(new Map());
  
  // Track concert data hash to detect changes in userInteractions
  const concertDataHashRef = useRef<Map<number, string>>(new Map());

  // Update markers when concerts change (with diffing for smooth transitions)
  useEffect(() => {
    console.log('🗺️ ConcertMap: concerts changed', { 
      count: concerts.length, 
      hasMap: !!mapRef.current, 
      hasClusterLayer: !!markersLayerRef.current 
    });
    
    if (!mapRef.current || !markersLayerRef.current) {
      console.log('⚠️ Map or cluster layer not ready yet');
      return;
    }

    const markers = markersLayerRef.current;
    const markerMap = markerMapRef.current;
    const dataHashMap = concertDataHashRef.current;
    
    // Create a set of current concert IDs
    const currentConcertIds = new Set(concerts.map(c => c.id));
    
    // Remove markers for concerts that are no longer in the list
    const markersToRemove: number[] = [];
    markerMap.forEach((marker, concertId) => {
      if (!currentConcertIds.has(concertId)) {
        markers.removeLayer(marker);
        markersToRemove.push(concertId);
        dataHashMap.delete(concertId);
      }
    });
    markersToRemove.forEach(id => markerMap.delete(id));
    console.log('🗑️ Removed markers:', markersToRemove.length);

    if (concerts.length === 0) {
      console.log('⚠️ No concerts to display');
      return;
    }

    const bounds: L.LatLngTuple[] = [];

    concerts.forEach((concert) => {
      if (!concert.coordinates) return;

      const { lat, lng } = concert.coordinates;
      bounds.push([lat, lng]);

      // Create a hash of the concert data to detect changes
      const dataHash = JSON.stringify({
        userInteractions: concert.userInteractions.map(ui => ({ userId: ui.userId, status: ui.status })),
        selectedFriendIds: selectedFriendIds.sort()
      });
      
      const existingHash = dataHashMap.get(concert.id);
      
      // Skip if marker exists AND data hasn't changed
      if (markerMap.has(concert.id) && existingHash === dataHash) {
        return;
      }
      
      // Remove old marker if it exists (data changed)
      if (markerMap.has(concert.id)) {
        console.log('🔄 Updating marker for concert:', concert.id, concert.eventName);
        markers.removeLayer(markerMap.get(concert.id)!);
        markerMap.delete(concert.id);
      }
      
      // Store the new hash
      dataHashMap.set(concert.id, dataHash);

      // Check if current user has this concert
      const hasCurrentUser = concert.userInteractions.some(ui => ui.userId === currentUserId);
      const ownStatus = concert.userInteractions.find(ui => ui.userId === currentUserId)?.status ?? 'NONE';
      const friendMarks = concert.userInteractions.filter(
        ui => ui.userId !== currentUserId && selectedFriendIds.includes(ui.userId) && isSaved(ui.status)
      );
      
      // Determine marker color - use current user's color if they have it
      const primaryColor = hasCurrentUser
        ? getUserColor(currentUserId, currentUserId, selectedFriendIds)
        : getUserColor(concert.userInteractions[0].userId, currentUserId, selectedFriendIds);
      
      const isShared = concert.userInteractions.length > 1;

      // One dot per friend who saved it.
      let friendBadge = '';
      if (friendMarks.length > 0) {
        const dots = friendMarks
          .map(ui => friendDot(getUserColor(ui.userId, currentUserId, selectedFriendIds), ui.status))
          .join('');
        
        friendBadge = `
          <div style="
            position: absolute;
            top: -7px;
            left: 18px;
            display: flex;
            gap: 2px;
            background: rgba(0,0,0,0.55);
            padding: 2px;
            border-radius: 8px;
          ">
            ${dots}
          </div>
        `;
      }

      // The user's own mark; friends' are the dots.
      const ownBadge = isSaved(ownStatus)
        ? `<div style="position: absolute; bottom: -8px; left: -8px; width: 18px; height: 18px; border-radius: 50%; background: ${
            ownStatus === 'GOING' ? '#b91c1c' : '#fef3c7'
          }; border: 1px solid white; box-shadow: 0 1px 3px rgba(0,0,0,0.4); display: flex; align-items: center; justify-content: center;">${statusSvg(
            ownStatus, 12, ownStatus === 'GOING' ? 'white' : '#92400e'
          )}</div>`
        : '';

      // Create custom icon
      const iconHtml = `
        <div style="
          background-color: ${primaryColor};
          width: 30px;
          height: 30px;
          border-radius: 50%;
          border: 3px solid white;
          box-shadow: 0 2px 8px rgba(0,0,0,0.3);
          display: flex;
          align-items: center;
          justify-content: center;
          position: relative;
        ">
          ${svgIcon(isShared ? FLAME : NOTE, '#fff', 16)}
          ${ownBadge}
          ${friendBadge}
        </div>
      `;

      const customIcon = L.divIcon({
        html: iconHtml,
        className: 'custom-concert-marker',
        iconSize: [30, 30],
        iconAnchor: [15, 15],
      });

      // Create marker with concert data attached
      const marker = L.marker([lat, lng], { 
        icon: customIcon,
        title: concert.eventName, // the marker's name: it has no text of its own
        concertData: concert,
      } as any);

      // Who is going and who is interested, for the popup
      const people = peopleByStatus(
        [...concert.userInteractions]
          .sort((a, b) => Number(b.userId === currentUserId) - Number(a.userId === currentUserId))
          .map(ui => ({ name: ui.userId === currentUserId ? 'You' : ui.username, status: ui.status }))
      );
      const userList = people.length === 0 ? '' : `
        <div style="font-size: 12px; color: #444; padding-top: 4px; border-top: 1px solid #eee; margin-bottom: 4px;">
          ${people.map(([label, names]) => `<div>${statusSvg(label === 'Going' ? 'GOING' : 'INTERESTED', 14, label === 'Going' ? '#b91c1c' : '#b45309')} <strong>${label}:</strong> ${names.map(escapeHtml).join(', ')}</div>`).join('')}
        </div>
      `;

      // Create popup content
      const primaryArtist = concert.artists.find(a => a.isPrimary) || concert.artists[0];
      const artistNames = concert.artists.map(a => a.artist.name).join(', ');
      
      const popupContent = `
        <div style="min-width: 200px;">
          <h3 style="font-weight: bold; margin-bottom: 8px; font-size: 14px;">
            ${escapeHtml(concert.eventName)}
          </h3>
          <div style="font-size: 12px; color: #666; margin-bottom: 4px;">
            <strong>${escapeHtml(artistNames)}</strong>
          </div>
          <div style="font-size: 12px; color: #666; margin-bottom: 4px;">
            ${escapeHtml(`${concert.cityMapping?.originalCity || 'Unknown'}, ${concert.country.name}`)}
          </div>
          <div style="font-size: 12px; color: #666; margin-bottom: 4px;">
            ${concertDay(concert.dateStart).toLocaleDateString()}
          </div>
          <div style="font-size: 12px; color: #666; margin-bottom: 8px;">
            ${escapeHtml(concert.venue)}
          </div>
          ${userList}
          <a 
            href="/concerts/${concert.id}" 
            style="
              display: inline-block;
              margin-top: 8px;
              padding: 4px 12px;
              background-color: #3B82F6;
              color: white;
              text-decoration: none;
              border-radius: 4px;
              font-size: 12px;
            "
          >
            View details
          </a>
        </div>
      `;

      marker.bindPopup(popupContent);

      // Handle marker click - find all concerts at this location
      if (onMarkerClick) {
        marker.on('click', (e) => {
          // Stop propagation to prevent map click handler from firing
          L.DomEvent.stopPropagation(e);
          
          // Find all concerts at the same coordinates
          const concertsAtLocation = concerts.filter(c => 
            c.coordinates && 
            c.coordinates.lat === lat && 
            c.coordinates.lng === lng
          );
          onMarkerClick(concertsAtLocation.map(c => c.id));
        });

        // Clear selection when popup is closed
        marker.on('popupclose', () => {
          onMarkerClick([]);
        });
      }

      // Add marker to cluster layer and track it
      markers.addLayer(marker);
      markerMap.set(concert.id, marker);
      console.log('➕ Added marker for concert:', concert.id, concert.eventName);
    });

    console.log('📊 Marker summary:', {
      totalConcerts: concerts.length,
      markersInMap: markerMap.size,
      boundsCount: bounds.length
    });

    // Fit bounds only on very first load (never again after that)
    if (bounds.length > 0 && !hasInitializedBoundsRef.current && concerts.length > 0) {
      console.log('🎯 Fitting bounds to markers (initial load only)');
      mapRef.current.fitBounds(bounds, { padding: [50, 50], maxZoom: 12 });
      hasInitializedBoundsRef.current = true;
    }
  }, [concerts, currentUserId, selectedFriendIds]);

  // Invalidate map size when sidebar is toggled
  useEffect(() => {
    if (!mapRef.current) return;
    
    // Wait for CSS transition to complete (300ms) before invalidating size
    const timer = setTimeout(() => {
      mapRef.current?.invalidateSize();
      console.log('🗺️ Map size invalidated after sidebar toggle');
    }, 350);
    
    return () => clearTimeout(timer);
  }, [sidebarMinimized]);

  // Recalculate viewport when triggered by filter changes
  useEffect(() => {
    if (!mapRef.current || !onViewportChangeRef.current || triggerViewportUpdate === 0) return;

    const updateVisibleConcerts = () => {
      try {
        const bounds = mapRef.current!.getBounds();
        const visibleIds: number[] = [];
        
        const currentConcerts = concertsRef.current;
        
        currentConcerts.forEach(concert => {
          if (concert.coordinates) {
            const { lat, lng } = concert.coordinates;
            if (bounds.contains([lat, lng])) {
              visibleIds.push(concert.id);
            }
          }
        });
        
        onViewportChangeRef.current!(visibleIds);
        console.log('🔄 Viewport recalculated after filter change');
      } catch (error) {
        console.log('Map not ready for viewport calculation');
      }
    };

    updateVisibleConcerts();
  }, [triggerViewportUpdate]);

  return (
    <>
      <style jsx global>{`
        .leaflet-marker-icon,
        .leaflet-marker-shadow {
          transition: opacity 0.3s ease-in-out !important;
        }
        
        .custom-cluster-icon {
          transition: all 0.3s ease-in-out !important;
        }
        
        .leaflet-marker-pane {
          will-change: transform;
        }
      `}</style>
      <div 
        id="concert-map" 
        className="absolute inset-0 z-0"
        style={{ background: '#f0f0f0' }}
      />
    </>
  );
}
