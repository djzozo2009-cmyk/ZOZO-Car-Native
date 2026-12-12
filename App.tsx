import React, { useEffect, useState, useCallback, useMemo, useRef } from "react";
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  TextInput,
  FlatList,
  Image,
  SafeAreaView,
  StatusBar,
  Linking,
  ActivityIndicator,
  PanResponder,
  GestureResponderEvent,
  ScrollView,
} from "react-native";
import { WebView } from "react-native-webview";
import * as Location from "expo-location";
import * as WebBrowser from "expo-web-browser";
import * as AuthSession from "expo-auth-session";
import * as SecureStore from "expo-secure-store";
import * as Calendar from "expo-calendar/legacy";
import * as Contacts from "expo-contacts/legacy";

WebBrowser.maybeCompleteAuthSession();

const APP_LOGOS = {
  maps: require("./assets/maps.png"),
  spotify: require("./assets/Spotify.png"),
  calendar: require("./assets/Calendar.png"),
  phone: require("./assets/Phone.png"),
};

const SPOTIFY_CLIENT_ID = "4c04f2fe2c2f4af4ad03bb261f1121dc";
const REDIRECT_URI = AuthSession.makeRedirectUri({
  scheme: "carplaydash",
  path: "spotify-callback",
});

const discovery = {
  authorizationEndpoint: "https://accounts.spotify.com/authorize",
  tokenEndpoint: "https://accounts.spotify.com/api/token",
};

type Mode =
  | "split"
  | "map"
  | "music"
  | "grid"
  | "calendar"
  | "phone"
  | "contacts";
type PhoneSubTab = "contacts" | "dialpad";
type MusicTab = "playlists" | "albums";
type RepeatMode = "off" | "context" | "track";
type MapViewMode = "standard" | "satellite";
type MapPerspectiveMode = "forward" | "north";
type SimSlot = "SIM 1" | "SIM 2";

interface LatLon {
  latitude: number;
  longitude: number;
}

interface SpotifyPlaylist {
  id: string;
  name: string;
  uri: string;
  images?: { url: string }[];
  tracks?: { total?: number; href?: string };
  items?: { total?: number; href?: string };
  isLikedSongs?: boolean;
  isRecentSongs?: boolean;
  isAlbum?: boolean;
  embeddedTracks?: SpotifyTrackItem[];
}

interface SpotifyTrackItem {
  id: string;
  name: string;
  artist: string;
  uri: string;
  image?: string;
}

interface PhoneContactItem {
  id: string;
  name: string;
  phone: string;
}

interface RecentCallItem {
  id: string;
  name: string;
  phone: string;
  sim: SimSlot;
  timeLabel: string;
}

interface CalendarEventItem {
  id: string;
  title: string;
  timeLabel: string;
  dateKey: string;
  dayOfMonth: number;
  isToday: boolean;
  monthKey: string;
  monthLabel: string;
}

const LIKED_SONGS_PLAYLIST_BASE: SpotifyPlaylist = {
  id: "liked-songs",
  name: "Kedvelt dalok",
  uri: "spotify:collection:tracks",
  tracks: { total: 0 },
  isLikedSongs: true,
};

const RECENT_SONGS_PLAYLIST_BASE: SpotifyPlaylist = {
  id: "recent-songs",
  name: "Legutóbb hallgatott",
  uri: "spotify:collection:recent",
  tracks: { total: 0 },
  isRecentSongs: true,
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = 3500
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

function formatDurationMs(ms: number): string {
  const safeMs = Math.max(0, Math.floor(ms || 0));
  const totalSec = Math.floor(safeMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs < 10 ? "0" : ""}${secs}`;
}

function formatDistanceMeters(meters: number): string {
  if (!Number.isFinite(meters) || meters <= 0) return "0 m";
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

function formatEtaSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0 perc";
  const mins = Math.max(1, Math.round(seconds / 60));
  if (mins < 60) return `${mins} perc`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours} ó ${remMins} p`;
}

function haversineMeters(a: LatLon, b: LatLon): number {
  const R = 6371000;
  const dLat = ((b.latitude - a.latitude) * Math.PI) / 180;
  const dLon = ((b.longitude - a.longitude) * Math.PI) / 180;
  const lat1 = (a.latitude * Math.PI) / 180;
  const lat2 = (b.latitude * Math.PI) / 180;
  const sinDLat = Math.sin(dLat / 2);
  const sinDLon = Math.sin(dLon / 2);
  const h =
    sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLon * sinDLon;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function bearingBetween(a: LatLon, b: LatLon): number {
  const lat1 = (a.latitude * Math.PI) / 180;
  const lat2 = (b.latitude * Math.PI) / 180;
  const dLon = ((b.longitude - a.longitude) * Math.PI) / 180;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function parseSpeedKmh(loc: Location.LocationObject): number {
  const spd = loc?.coords?.speed;
  if (typeof spd === "number" && Number.isFinite(spd) && spd > 0.35) {
    return Math.round(spd * 3.6);
  }
  return 0;
}

function getCurrentMonthKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function getTodayDateKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(
    2,
    "0"
  )}-${String(now.getDate()).padStart(2, "0")}`;
}

function formatMonthTitle(monthKey: string): string {
  const parts = monthKey.split("-");
  if (parts.length !== 2) return monthKey;
  const year = Number(parts[0]);
  const monthIdx = Number(parts[1]) - 1;
  if (!year || monthIdx < 0 || monthIdx > 11) return monthKey;
  return new Date(year, monthIdx, 1).toLocaleDateString([], {
    year: "numeric",
    month: "long",
  });
}

function shiftMonthKey(monthKey: string, deltaMonths: number): string {
  const parts = monthKey.split("-");
  const now = new Date();
  const baseYear = parts.length === 2 ? Number(parts[0]) : now.getFullYear();
  const baseMonth = parts.length === 2 ? Number(parts[1]) - 1 : now.getMonth();
  const target = new Date(baseYear, baseMonth + deltaMonths, 1);
  return `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(
    2,
    "0"
  )}`;
}

function normalizeEventTitleKey(title: string): string {
  return title
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function parseSpotifyTracksFromRaw(rawItems: any[]): SpotifyTrackItem[] {
  const result: SpotifyTrackItem[] = [];
  for (const entry of rawItems || []) {
    const tr = entry?.track ?? entry?.item ?? entry;
    if (!tr || !tr.uri || !tr.name) continue;
    result.push({
      id: tr.id || tr.uri,
      name: tr.name,
      artist: (tr.artists || [])
        .map((a: any) => a?.name)
        .filter(Boolean)
        .join(", "),
      uri: tr.uri,
      image: tr.album?.images?.[0]?.url,
    });
  }
  return result;
}

function extractPlaylistIdFromUri(uri?: string | null): string | null {
  if (!uri || typeof uri !== "string") return null;
  const match = uri.match(/spotify:playlist:([a-zA-Z0-9_-]+)/);
  return match ? match[1] : null;
}

function orderPlaylistsWithLikedTopAndLastPlayed(
  items: SpotifyPlaylist[],
  lastPlayedPlaylistId: string | null
): SpotifyPlaylist[] {
  const liked: SpotifyPlaylist[] = [];
  const lastPlayed: SpotifyPlaylist[] = [];
  const others: SpotifyPlaylist[] = [];

  for (const item of items) {
    if (item.isLikedSongs) {
      liked.push(item);
    } else if (lastPlayedPlaylistId && item.id === lastPlayedPlaylistId) {
      lastPlayed.push(item);
    } else {
      others.push(item);
    }
  }

  return [...liked, ...lastPlayed, ...others];
}

export default function App() {
  const [mode, setMode] = useState<Mode>("grid");
  const [phoneSubTab, setPhoneSubTab] = useState<PhoneSubTab>("contacts");
  const [musicTab, setMusicTab] = useState<MusicTab>("playlists");
  const [timeStr, setTimeStr] = useState<string>("");
  const [offlineOnlyMode, setOfflineOnlyMode] = useState<boolean>(false);

  // Naptár
  const [calendarEvents, setCalendarEvents] = useState<CalendarEventItem[]>([]);
  const [calendarStatus, setCalendarStatus] = useState<string>("");
  const [isLoadingCalendar, setIsLoadingCalendar] = useState<boolean>(false);
  const [activeMonthKey, setActiveMonthKey] = useState<string>(
    getCurrentMonthKey()
  );
  const [selectedDateKey, setSelectedDateKey] = useState<string>(
    getTodayDateKey()
  );

  // Telefon, legutóbbiak & névjegyek
  const [phoneNumber, setPhoneNumber] = useState<string>("");
  const [lastUsedSim, setLastUsedSim] = useState<SimSlot>("SIM 1");
  const [callStatus, setCallStatus] = useState<string>("SIM 1 aktív · Offline kész");
  const [recentCalls, setRecentCalls] = useState<RecentCallItem[]>([]);
  const [contactsList, setContactsList] = useState<PhoneContactItem[]>([]);
  const [contactSearch, setContactSearch] = useState<string>("");
  const [isLoadingContacts, setIsLoadingContacts] = useState<boolean>(false);

  // GPS térkép, útvonal, szabad követés, sebesség és nézetmódok
  const [mapSearchQuery, setMapSearchQuery] = useState<string>("");
  const [mapType, setMapType] = useState<MapViewMode>("standard");
  const [perspectiveMode, setPerspectiveMode] =
    useState<MapPerspectiveMode>("forward");
  const [freeFollow, setFreeFollow] = useState<boolean>(true);
  const [speedKmh, setSpeedKmh] = useState<number>(0);
  const [mapStatus, setMapStatus] = useState<string>(
    "Offline GPS kész — koppints a térképre vagy írj koordinátát"
  );
  const [currentPos, setCurrentPos] = useState<LatLon>({
    latitude: 47.5968,
    longitude: 17.0247,
  });
  const [destination, setDestination] = useState<{
    coord: LatLon;
    label: string;
  } | null>(null);
  const [routeCoords, setRouteCoords] = useState<LatLon[]>([]);
  const [routeSummary, setRouteSummary] = useState<string>("");
  const [isNavigating, setIsNavigating] = useState<boolean>(false);
  const [activeDestinationLabel, setActiveDestinationLabel] =
    useState<string>("");
  const [headingDeg, setHeadingDeg] = useState<number>(0);
  const [webMapReady, setWebMapReady] = useState<boolean>(false);

  const mapWebViewRef = useRef<WebView | null>(null);
  const locationSubRef = useRef<Location.LocationSubscription | null>(null);
  const speedSubRef = useRef<Location.LocationSubscription | null>(null);
  const lastSpeedSampleAtRef = useRef<number>(0);
  const forceNextViewSyncRef = useRef<boolean>(true);
  const destinationRef = useRef<{ coord: LatLon; label: string } | null>(null);
  const isNavigatingRef = useRef<boolean>(false);
  const freeFollowRef = useRef<boolean>(freeFollow);
  const currentPosRef = useRef<LatLon>(currentPos);
  const headingDegRef = useRef<number>(headingDeg);
  const perspectiveModeRef = useRef<MapPerspectiveMode>(perspectiveMode);
  const speedKmhRef = useRef<number>(speedKmh);
  const offlineOnlyModeRef = useRef<boolean>(offlineOnlyMode);

  useEffect(() => {
    destinationRef.current = destination;
  }, [destination]);

  useEffect(() => {
    isNavigatingRef.current = isNavigating;
  }, [isNavigating]);

  useEffect(() => {
    freeFollowRef.current = freeFollow;
  }, [freeFollow]);

  useEffect(() => {
    currentPosRef.current = currentPos;
  }, [currentPos]);

  useEffect(() => {
    headingDegRef.current = headingDeg;
  }, [headingDeg]);

  useEffect(() => {
    perspectiveModeRef.current = perspectiveMode;
  }, [perspectiveMode]);

  useEffect(() => {
    speedKmhRef.current = speedKmh;
  }, [speedKmh]);

  useEffect(() => {
    offlineOnlyModeRef.current = offlineOnlyMode;
  }, [offlineOnlyMode]);

  // Spotify auth & könyvtár
  const [token, setToken] = useState<string | null>(null);
  const [playlists, setPlaylists] = useState<SpotifyPlaylist[]>([
    LIKED_SONGS_PLAYLIST_BASE,
  ]);
  const [albums, setAlbums] = useState<SpotifyPlaylist[]>([]);
  const [selectedPlaylist, setSelectedPlaylist] = useState<SpotifyPlaylist | null>(
    null
  );
  const [tracks, setTracks] = useState<SpotifyTrackItem[]>([]);
  const [likedFilterQuery, setLikedFilterQuery] = useState<string>("");
  const [isLoadingTracks, setIsLoadingTracks] = useState<boolean>(false);

  const cachedDeviceIdRef = useRef<{ id: string; fetchedAt: number } | null>(
    null
  );
  const likedTracksCacheRef = useRef<{
    tracks: SpotifyTrackItem[];
    fetchedAt: number;
  } | null>(null);
  const playlistTracksCacheRef = useRef<
    Map<string, { tracks: SpotifyTrackItem[]; fetchedAt: number }>
  >(new Map());
  const trackLoadSessionRef = useRef<number>(0);
  const playbackQueueRef = useRef<SpotifyTrackItem[]>([]);
  const queueIndexRef = useRef<number>(-1);
  const activeContextUriRef = useRef<string | null>(null);
  const lastContextUriRef = useRef<string | null>(null);
  const lastTrackUriRef = useRef<string | null>(null);
  const lastListenedPlaylistIdRef = useRef<string | null>(null);
  const lastManualPlayAtRef = useRef<number>(0);

  const [statusMessage, setStatusMessage] = useState<string>("");
  const [needsSpotifyWake, setNeedsSpotifyWake] = useState<boolean>(false);
  const [nowPlayingTrack, setNowPlayingTrack] = useState<SpotifyTrackItem | null>(
    null
  );
  const [nowPlayingName, setNowPlayingName] = useState<string>("");
  const [isExpandedPlayer, setIsExpandedPlayer] = useState<boolean>(false);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isShuffled, setIsShuffled] = useState<boolean>(false);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>("off");

  const [positionMs, setPositionMs] = useState<number>(0);
  const [durationMs, setDurationMs] = useState<number>(0);
  const [isScrubbing, setIsScrubbing] = useState<boolean>(false);
  const [scrubPreviewMs, setScrubPreviewMs] = useState<number>(0);
  const [seekBarWidth, setSeekBarWidth] = useState<number>(1);

  const isScrubbingRef = useRef<boolean>(false);
  const seekBarWidthRef = useRef<number>(1);
  const durationMsRef = useRef<number>(0);
  const scrubPreviewMsRef = useRef<number>(0);
  const positionMsRef = useRef<number>(0);
  const nowPlayingTrackRef = useRef<SpotifyTrackItem | null>(null);
  const isShuffledRef = useRef<boolean>(false);

  useEffect(() => {
    isScrubbingRef.current = isScrubbing;
  }, [isScrubbing]);

  useEffect(() => {
    seekBarWidthRef.current = Math.max(1, seekBarWidth);
  }, [seekBarWidth]);

  useEffect(() => {
    durationMsRef.current = durationMs;
  }, [durationMs]);

  useEffect(() => {
    scrubPreviewMsRef.current = scrubPreviewMs;
  }, [scrubPreviewMs]);

  useEffect(() => {
    positionMsRef.current = positionMs;
  }, [positionMs]);

  useEffect(() => {
    nowPlayingTrackRef.current = nowPlayingTrack;
  }, [nowPlayingTrack]);

  useEffect(() => {
    isShuffledRef.current = isShuffled;
  }, [isShuffled]);

  const [request, response, promptAsync] = AuthSession.useAuthRequest(
    {
      clientId: SPOTIFY_CLIENT_ID,
      scopes: [
        "playlist-read-private",
        "playlist-read-collaborative",
        "user-library-read",
        "user-read-recently-played",
        "user-modify-playback-state",
        "user-read-playback-state",
      ],
      usePKCE: true,
      redirectUri: REDIRECT_URI,
    },
    discovery
  );

  useEffect(() => {
    const updateClock = () => {
      const now = new Date();
      setTimeStr(
        now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      );
    };
    updateClock();
    const interval = setInterval(updateClock, 1000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const savedOffline = await SecureStore.getItemAsync("offline_only_mode");
        if (savedOffline === "1") {
          setOfflineOnlyMode(true);
          offlineOnlyModeRef.current = true;
          setStatusMessage("Offline mód — a letöltött Spotify zenét a Spotify appban vezéreld");
        }
        const savedSim = await SecureStore.getItemAsync("last_used_sim");
        if (savedSim === "SIM 1" || savedSim === "SIM 2") {
          setLastUsedSim(savedSim);
          setCallStatus(`${savedSim} aktív · Offline kész`);
        }
        const savedRecents = await SecureStore.getItemAsync("recent_calls_v1");
        if (savedRecents) {
          const parsed = JSON.parse(savedRecents);
          if (Array.isArray(parsed)) {
            setRecentCalls(parsed.slice(0, 25));
          }
        }
        const savedLastPlaylistId = await SecureStore.getItemAsync(
          "last_listened_playlist_id"
        );
        if (savedLastPlaylistId) {
          lastListenedPlaylistIdRef.current = savedLastPlaylistId;
        }
        const savedLastPos = await SecureStore.getItemAsync("offline_last_pos");
        if (savedLastPos) {
          const parsedPos = JSON.parse(savedLastPos);
          if (
            typeof parsedPos?.latitude === "number" &&
            typeof parsedPos?.longitude === "number"
          ) {
            setCurrentPos(parsedPos);
            currentPosRef.current = parsedPos;
          }
        }
      } catch {}
    })();
  }, []);

  const toggleOfflineMode = useCallback(async () => {
    const next = !offlineOnlyModeRef.current;
    setOfflineOnlyMode(next);
    offlineOnlyModeRef.current = next;
    try {
      await SecureStore.setItemAsync("offline_only_mode", next ? "1" : "0");
    } catch {}
    setStatusMessage(
      next
        ? "Offline mód BE — letöltött Spotify zenét a Spotify appból vezéreld"
        : "Online mód BE — Spotify API vezérlés aktív"
    );
  }, []);

  const recordLastListenedPlaylist = useCallback((playlistUri?: string | null) => {
    const pid = extractPlaylistIdFromUri(playlistUri);
    if (!pid) return;
    lastListenedPlaylistIdRef.current = pid;
    SecureStore.setItemAsync("last_listened_playlist_id", pid).catch(() => {});
    setPlaylists((prev) =>
      orderPlaylistsWithLikedTopAndLastPlayed(prev, pid)
    );
  }, []);

  const selectSimSlot = useCallback(async (sim: SimSlot) => {
    setLastUsedSim(sim);
    setCallStatus(`${sim} kiválasztva`);
    try {
      await SecureStore.setItemAsync("last_used_sim", sim);
    } catch {}
  }, []);

  const postToWebMap = useCallback(
    (payload: Record<string, any>) => {
      if (!webMapReady) return;
      mapWebViewRef.current?.postMessage(JSON.stringify(payload));
    },
    [webMapReady]
  );

  useEffect(() => {
    if (mode === "map" || mode === "split") {
      setFreeFollow(true);
      freeFollowRef.current = true;
      forceNextViewSyncRef.current = true;
      const pos = currentPosRef.current;
      postToWebMap({
        type: "setView",
        lat: pos.latitude,
        lon: pos.longitude,
        heading: headingDegRef.current,
        perspective: perspectiveModeRef.current,
        navigating: isNavigatingRef.current,
        force: true,
      });
    }
  }, [mode, postToWebMap]);

  useEffect(() => {
    const shouldTrackLiveMap = mode === "map" || mode === "split";
    if (!shouldTrackLiveMap) {
      if (speedSubRef.current) {
        speedSubRef.current.remove();
        speedSubRef.current = null;
      }
      setSpeedKmh(0);
      return;
    }

    let cancelled = false;
    setSpeedKmh(0);

    const staleWatchdog = setInterval(() => {
      if (cancelled) return;
      if (Date.now() - lastSpeedSampleAtRef.current > 2400) {
        setSpeedKmh(0);
      }
    }, 1500);

    (async () => {
      try {
        const perm = await Location.requestForegroundPermissionsAsync();
        if (perm.status !== "granted" || cancelled) return;

        const current = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.BestForNavigation,
        });
        if (!cancelled) {
          lastSpeedSampleAtRef.current = Date.now();
          const initPos: LatLon = {
            latitude: current.coords.latitude,
            longitude: current.coords.longitude,
          };
          setCurrentPos(initPos);
          currentPosRef.current = initPos;
          SecureStore.setItemAsync(
            "offline_last_pos",
            JSON.stringify(initPos)
          ).catch(() => {});
          setSpeedKmh(parseSpeedKmh(current));
          if (
            typeof current.coords.heading === "number" &&
            current.coords.heading >= 0
          ) {
            setHeadingDeg(current.coords.heading);
          }
          if (freeFollowRef.current || isNavigatingRef.current) {
            postToWebMap({
              type: "setView",
              lat: initPos.latitude,
              lon: initPos.longitude,
              heading:
                typeof current.coords.heading === "number" &&
                current.coords.heading >= 0
                  ? current.coords.heading
                  : headingDegRef.current,
              perspective: perspectiveModeRef.current,
              navigating: isNavigatingRef.current,
              force: true,
            });
          }
        }

        speedSubRef.current = await Location.watchPositionAsync(
          {
            accuracy: Location.Accuracy.BestForNavigation,
            timeInterval: 800,
            distanceInterval: 1,
          },
          (loc) => {
            if (cancelled) return;
            lastSpeedSampleAtRef.current = Date.now();
            setSpeedKmh(parseSpeedKmh(loc));

            const nextCoord: LatLon = {
              latitude: loc.coords.latitude,
              longitude: loc.coords.longitude,
            };
            const prevCoord = currentPosRef.current;
            setCurrentPos(nextCoord);
            currentPosRef.current = nextCoord;
            SecureStore.setItemAsync(
              "offline_last_pos",
              JSON.stringify(nextCoord)
            ).catch(() => {});

            if (
              typeof loc.coords.heading === "number" &&
              loc.coords.heading >= 0
            ) {
              setHeadingDeg(loc.coords.heading);
            } else if (haversineMeters(prevCoord, nextCoord) > 2.5) {
              const b = bearingBetween(prevCoord, nextCoord);
              setHeadingDeg(b);
            }
          }
        );
      } catch {
        if (!cancelled) setSpeedKmh(0);
      }
    })();

    return () => {
      cancelled = true;
      clearInterval(staleWatchdog);
      if (speedSubRef.current) {
        speedSubRef.current.remove();
        speedSubRef.current = null;
      }
    };
  }, [mode, postToWebMap]);

  useEffect(() => {
    postToWebMap({ type: "setLayer", mode: mapType });
  }, [mapType, postToWebMap]);

  useEffect(() => {
    postToWebMap({
      type: "setPositions",
      current: currentPos,
      destination: destination?.coord || null,
      heading: headingDeg,
      perspective: perspectiveMode,
      followNav: isNavigating,
      navigating: isNavigating,
    });

    const shouldFollowView = isNavigating || freeFollow;
    if (!shouldFollowView) return;

    const forceSync = forceNextViewSyncRef.current;
    forceNextViewSyncRef.current = false;

    postToWebMap({
      type: "setView",
      lat: currentPos.latitude,
      lon: currentPos.longitude,
      heading: headingDeg,
      perspective: perspectiveMode,
      navigating: isNavigating,
      force: forceSync,
    });
  }, [
    currentPos,
    destination,
    headingDeg,
    perspectiveMode,
    isNavigating,
    freeFollow,
    postToWebMap,
  ]);

  useEffect(() => {
    postToWebMap({
      type: "setRoute",
      coords: routeCoords,
    });
  }, [routeCoords, postToWebMap]);

  const acquireCurrentPosition = useCallback(async (): Promise<LatLon | null> => {
    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status !== "granted") {
        setMapStatus("GPS engedély szükséges a saját helyhez");
        return currentPosRef.current;
      }
      const loc = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });
      const pos: LatLon = {
        latitude: loc.coords.latitude,
        longitude: loc.coords.longitude,
      };
      setCurrentPos(pos);
      currentPosRef.current = pos;
      SecureStore.setItemAsync("offline_last_pos", JSON.stringify(pos)).catch(
        () => {}
      );
      if (typeof loc.coords.heading === "number" && loc.coords.heading >= 0) {
        setHeadingDeg(loc.coords.heading);
      }
      return pos;
    } catch {
      return currentPosRef.current;
    }
  }, []);

  const updateRouteLine = useCallback(
    (origin: LatLon, destCoord: LatLon, destLabel: string, currentSpd: number) => {
      const line: LatLon[] = [origin, destCoord];
      setRouteCoords(line);
      const distMeters = haversineMeters(origin, destCoord);
      const effectiveKmh = currentSpd > 10 ? currentSpd : 50;
      const etaSeconds = (distMeters / 1000 / effectiveKmh) * 3600;
      const summary = `${formatDistanceMeters(distMeters)} · ~${formatEtaSeconds(
        etaSeconds
      )}`;
      setRouteSummary(summary);
      setMapStatus(`${destLabel} — ${summary}`);
      postToWebMap({ type: "setRoute", coords: line });
    },
    [postToWebMap]
  );

  const handleTapDestination = useCallback(
    async (lat: number, lon: number) => {
      if (isNavigatingRef.current) return;
      const pinCoord: LatLon = { latitude: lat, longitude: lon };
      const pinLabel = `Úticél (${lat.toFixed(4)}, ${lon.toFixed(4)})`;
      const destObj = { coord: pinCoord, label: pinLabel };
      setDestination(destObj);
      destinationRef.current = destObj;

      const origin = (await acquireCurrentPosition()) || currentPosRef.current;
      updateRouteLine(origin, pinCoord, pinLabel, speedKmhRef.current);
    },
    [acquireCurrentPosition, updateRouteLine]
  );

  const parseCoordsFromText = (input: string): LatLon | null => {
    const cleaned = input.trim().replace(",", " ");
    const parts = cleaned.split(/\s+/).filter(Boolean);
    if (parts.length === 2) {
      const lat = parseFloat(parts[0]);
      const lon = parseFloat(parts[1]);
      if (
        Number.isFinite(lat) &&
        Number.isFinite(lon) &&
        lat >= -90 &&
        lat <= 90 &&
        lon >= -180 &&
        lon <= 180
      ) {
        return { latitude: lat, longitude: lon };
      }
    }
    return null;
  };

  const clearMapSearchAndDestination = useCallback(() => {
    if (isNavigatingRef.current) return;
    setMapSearchQuery("");
    setDestination(null);
    destinationRef.current = null;
    setRouteCoords([]);
    setRouteSummary("");
    setFreeFollow(true);
    freeFollowRef.current = true;
    forceNextViewSyncRef.current = true;
    setMapStatus("Offline GPS kész — koppints a térképre vagy írj koordinátát");
    postToWebMap({ type: "clearDestinationAndRoute" });
  }, [postToWebMap]);

  const centerOnCurrentLocation = useCallback(async () => {
    setFreeFollow(true);
    freeFollowRef.current = true;
    forceNextViewSyncRef.current = true;

    const cachedPos = currentPosRef.current;
    postToWebMap({
      type: "setView",
      lat: cachedPos.latitude,
      lon: cachedPos.longitude,
      heading: headingDegRef.current,
      perspective: perspectiveModeRef.current,
      navigating: isNavigatingRef.current,
      force: true,
    });

    const pos = (await acquireCurrentPosition()) || cachedPos;
    postToWebMap({
      type: "setView",
      lat: pos.latitude,
      lon: pos.longitude,
      heading: headingDegRef.current,
      perspective: perspectiveModeRef.current,
      navigating: isNavigatingRef.current,
      force: true,
    });
    setMapStatus("GPS követés aktív");
  }, [acquireCurrentPosition, postToWebMap]);

  const handleMapSearch = async () => {
    const query = mapSearchQuery.trim();
    if (!query) return;

    const parsed = parseCoordsFromText(query);
    if (parsed) {
      const label = `Koordináta (${parsed.latitude.toFixed(4)}, ${parsed.longitude.toFixed(4)})`;
      const destObj = { coord: parsed, label };
      setDestination(destObj);
      destinationRef.current = destObj;

      const origin = (await acquireCurrentPosition()) || currentPosRef.current;
      updateRouteLine(origin, parsed, label, speedKmhRef.current);
      postToWebMap({
        type: "setView",
        lat: parsed.latitude,
        lon: parsed.longitude,
        force: true,
      });
      return;
    }

    if (offlineOnlyModeRef.current) {
      setMapStatus(
        "Offline mód: írj be koordinátát (pl. 47.59 17.02) vagy koppints a térképre"
      );
      return;
    }

    try {
      const res = await fetchWithTimeout(
        `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(
          query
        )}`,
        {
          headers: { "User-Agent": "CarPlayDashboard/1.0" },
        },
        3000
      );
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0) {
        const lat = parseFloat(data[0].lat);
        const lon = parseFloat(data[0].lon);
        const label =
          (data[0].display_name || query).split(",").slice(0, 2).join(", ");
        const destCoord: LatLon = { latitude: lat, longitude: lon };
        const destObj = { coord: destCoord, label };
        setDestination(destObj);
        destinationRef.current = destObj;

        const origin = (await acquireCurrentPosition()) || currentPosRef.current;
        updateRouteLine(origin, destCoord, label, speedKmhRef.current);
        postToWebMap({
          type: "setView",
          lat,
          lon,
          force: true,
        });
        return;
      }
      setMapStatus("Nincs találat — próbálj koordinátát (pl. 47.59 17.02)");
    } catch {
      setMapStatus(
        "Offline módban koppints a térképre, vagy írj be koordinátát (pl. 47.59 17.02)"
      );
    }
  };

  const stopNavigation = useCallback(() => {
    if (locationSubRef.current) {
      locationSubRef.current.remove();
      locationSubRef.current = null;
    }
    setIsNavigating(false);
    isNavigatingRef.current = false;
    setFreeFollow(true);
    freeFollowRef.current = true;
    forceNextViewSyncRef.current = true;
    setSpeedKmh(0);
    setActiveDestinationLabel("");
    setMapStatus("Navigáció leállítva");
    postToWebMap({
      type: "setNavMode",
      navigating: false,
      heading: headingDegRef.current,
      perspective: perspectiveModeRef.current,
    });
  }, [postToWebMap]);

  const startNavigation = useCallback(async () => {
    let activeDest = destinationRef.current;
    if (!activeDest && mapSearchQuery.trim()) {
      await handleMapSearch();
      activeDest = destinationRef.current;
    }
    if (!activeDest) {
      setMapStatus("Koppints a térképre az úticél kijelöléséhez");
      return;
    }

    const perm = await Location.requestForegroundPermissionsAsync();
    if (perm.status !== "granted") {
      setMapStatus("GPS engedély szükséges a navigációhoz");
      return;
    }

    if (locationSubRef.current) {
      locationSubRef.current.remove();
      locationSubRef.current = null;
    }

    setIsNavigating(true);
    isNavigatingRef.current = true;
    setFreeFollow(true);
    freeFollowRef.current = true;
    forceNextViewSyncRef.current = true;
    setActiveDestinationLabel(activeDest.label);
    const startPos = (await acquireCurrentPosition()) || currentPosRef.current;
    updateRouteLine(
      startPos,
      activeDest.coord,
      activeDest.label,
      speedKmhRef.current
    );

    postToWebMap({
      type: "setView",
      lat: startPos.latitude,
      lon: startPos.longitude,
      heading: headingDegRef.current,
      perspective: perspectiveModeRef.current,
      navigating: true,
      force: true,
    });

    locationSubRef.current = await Location.watchPositionAsync(
      {
        accuracy: Location.Accuracy.High,
        timeInterval: 800,
        distanceInterval: 2,
      },
      (loc) => {
        lastSpeedSampleAtRef.current = Date.now();
        const spd = parseSpeedKmh(loc);
        setSpeedKmh(spd);

        const nextPos: LatLon = {
          latitude: loc.coords.latitude,
          longitude: loc.coords.longitude,
        };
        const prevPos = currentPosRef.current;
        setCurrentPos(nextPos);
        currentPosRef.current = nextPos;

        const hdg =
          typeof loc.coords.heading === "number" && loc.coords.heading >= 0
            ? loc.coords.heading
            : haversineMeters(prevPos, nextPos) > 2.5
            ? bearingBetween(prevPos, nextPos)
            : headingDegRef.current;
        setHeadingDeg(hdg);

        const curDest = destinationRef.current;
        if (!curDest) return;

        const distToDest = haversineMeters(nextPos, curDest.coord);
        if (distToDest < 35) {
          setMapStatus(`Megérkeztél: ${curDest.label}`);
          stopNavigation();
          return;
        }

        updateRouteLine(nextPos, curDest.coord, curDest.label, spd);
      }
    );
  }, [
    acquireCurrentPosition,
    handleMapSearch,
    mapSearchQuery,
    postToWebMap,
    stopNavigation,
    updateRouteLine,
  ]);

  useEffect(() => {
    return () => {
      if (locationSubRef.current) {
        locationSubRef.current.remove();
      }
      if (speedSubRef.current) {
        speedSubRef.current.remove();
      }
    };
  }, []);

  const mapHtml = useMemo(
    () => `
<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
  <style>
    html, body, #map {
      margin: 0; padding: 0; width: 100%; height: 100%;
      background: #0f172a; overflow: hidden;
    }
    .leaflet-control-attribution { display: none !important; }
    .leaflet-control-zoom { display: none !important; }
    .user-marker-arrow {
      width: 0; height: 0;
      border-left: 10px solid transparent;
      border-right: 10px solid transparent;
      border-bottom: 22px solid #38bdf8;
      filter: drop-shadow(0 0 4px rgba(0,0,0,0.7));
      transform-origin: 50% 65%;
    }
  </style>
</head>
<body>
  <div id="map"></div>
  <script>
    var state = {
      lat: ${currentPos.latitude},
      lon: ${currentPos.longitude},
      dest: null,
      route: [],
      heading: 0,
      perspective: 'forward',
      navigating: false,
      layer: 'standard'
    };

    var map = L.map('map', {
      center: [state.lat, state.lon],
      zoom: 15,
      zoomControl: false,
      attributionControl: false
    });

    var osmLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19
    });

    var topoLayer = L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
      maxZoom: 17
    });

    osmLayer.addTo(map);

    var userIcon = L.divIcon({
      className: 'user-marker-wrap',
      html: '<div id="userArrow" class="user-marker-arrow"></div>',
      iconSize: [24, 24],
      iconAnchor: [12, 12]
    });

    var userMarker = L.marker([state.lat, state.lon], { icon: userIcon }).addTo(map);
    var destMarker = null;
    var routeLine = L.polyline([], { color: '#38bdf8', weight: 5, dashArray: '10, 8' }).addTo(map);

    function applyHeadingRotation() {
      var el = document.getElementById('userArrow');
      if (el) {
        var rot = (state.navigating && state.perspective === 'forward') ? 0 : state.heading;
        el.style.transform = 'rotate(' + rot + 'deg)';
      }
    }

    function syncMapElements() {
      userMarker.setLatLng([state.lat, state.lon]);
      applyHeadingRotation();

      if (state.dest) {
        if (!destMarker) {
          destMarker = L.circleMarker([state.dest.latitude, state.dest.longitude], {
            radius: 10,
            fillColor: '#22c55e',
            color: '#052e16',
            weight: 3,
            opacity: 1,
            fillOpacity: 1
          }).addTo(map);
        } else {
          destMarker.setLatLng([state.dest.latitude, state.dest.longitude]);
        }
      } else if (destMarker) {
        map.removeLayer(destMarker);
        destMarker = null;
      }

      if (Array.isArray(state.route) && state.route.length > 1) {
        routeLine.setLatLngs(state.route.map(function(p) { return [p.latitude, p.longitude]; }));
      } else {
        routeLine.setLatLngs([]);
      }
    }

    map.on('click', function(e) {
      if (state.navigating) return;
      state.dest = { latitude: e.latlng.lat, longitude: e.latlng.lng };
      syncMapElements();
      if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'singleClickPin',
          lat: e.latlng.lat,
          lon: e.latlng.lng
        }));
      }
    });

    function handleMsg(event) {
      try {
        var data = JSON.parse(event.data);
        if (data.type === 'setLayer') {
          state.layer = data.mode || 'standard';
          if (state.layer === 'satellite') {
            if (map.hasLayer(osmLayer)) map.removeLayer(osmLayer);
            if (!map.hasLayer(topoLayer)) topoLayer.addTo(map);
          } else {
            if (map.hasLayer(topoLayer)) map.removeLayer(topoLayer);
            if (!map.hasLayer(osmLayer)) osmLayer.addTo(map);
          }
        } else if (data.type === 'setNavMode') {
          state.navigating = Boolean(data.navigating);
          if (typeof data.heading === 'number') state.heading = data.heading;
          if (data.perspective) state.perspective = data.perspective;
          applyHeadingRotation();
        } else if (data.type === 'setView') {
          if (typeof data.lat === 'number') state.lat = data.lat;
          if (typeof data.lon === 'number') state.lon = data.lon;
          if (typeof data.heading === 'number') state.heading = data.heading;
          if (data.perspective) state.perspective = data.perspective;
          if (typeof data.navigating === 'boolean') state.navigating = data.navigating;
          syncMapElements();
          map.setView([state.lat, state.lon], data.force ? 16 : map.getZoom(), { animate: true });
        } else if (data.type === 'setPositions') {
          if (data.current) {
            state.lat = data.current.latitude;
            state.lon = data.current.longitude;
          }
          state.dest = data.destination || null;
          if (typeof data.heading === 'number') state.heading = data.heading;
          if (data.perspective) state.perspective = data.perspective;
          if (typeof data.navigating === 'boolean') state.navigating = data.navigating;
          syncMapElements();
        } else if (data.type === 'setRoute') {
          state.route = Array.isArray(data.coords) ? data.coords : [];
          syncMapElements();
        } else if (data.type === 'clearDestinationAndRoute') {
          state.dest = null;
          state.route = [];
          syncMapElements();
        }
      } catch (e) {}
    }

    document.addEventListener('message', handleMsg);
    window.addEventListener('message', handleMsg);
    setTimeout(function() {
      map.invalidateSize();
      syncMapElements();
    }, 120);
  </script>
</body>
</html>
`,
    []
  );

  const loadAllCalendarsEvents = useCallback(async () => {
    setIsLoadingCalendar(true);
    try {
      const perm = await Calendar.requestCalendarPermissionsAsync();
      if (perm.status !== "granted") {
        setCalendarStatus(
          `Nincs naptárengedély (${perm.status}) — engedélyezd a telefon beállításaiban`
        );
        setCalendarEvents([]);
        return;
      }

      const calendars = await Calendar.getCalendarsAsync(
        Calendar.EntityTypes.EVENT
      );
      const calIds: string[] = [];
      for (const c of calendars || []) {
        if (c?.id) calIds.push(c.id);
      }

      if (calIds.length === 0) {
        setCalendarStatus("Nem található naptár a készüléken");
        setCalendarEvents([]);
        return;
      }

      const start = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
      start.setHours(0, 0, 0, 0);
      const end = new Date(Date.now() + 730 * 24 * 60 * 60 * 1000);
      end.setHours(23, 59, 59, 999);

      const todayKey = getTodayDateKey();
      const events = await Calendar.getEventsAsync(calIds, start, end);

      const sorted = (events || [])
        .filter((ev) => Boolean(ev?.title))
        .sort(
          (a, b) =>
            new Date(a.startDate).getTime() - new Date(b.startDate).getTime()
        );

      const seenEventKeys = new Set<string>();
      const parsed: CalendarEventItem[] = [];

      for (let idx = 0; idx < sorted.length; idx++) {
        const ev = sorted[idx];
        const dt = new Date(ev.startDate);
        const yyyy = dt.getFullYear();
        const mm = String(dt.getMonth() + 1).padStart(2, "0");
        const dd = String(dt.getDate()).padStart(2, "0");
        const dKey = `${yyyy}-${mm}-${dd}`;
        const mKey = `${yyyy}-${mm}`;
        const timePart = dt.toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        });

        const normTitle = normalizeEventTitleKey(ev.title || "");
        const dedupKey = `${dKey}__${timePart}__${normTitle}`;
        if (seenEventKeys.has(dedupKey)) continue;
        seenEventKeys.add(dedupKey);

        parsed.push({
          id: ev.id || `cal-${idx}`,
          title: (ev.title || "").trim(),
          timeLabel: `${mm}.${dd}. ${timePart}`,
          dateKey: dKey,
          dayOfMonth: dt.getDate(),
          isToday: dKey === todayKey,
          monthKey: mKey,
          monthLabel: dt.toLocaleDateString([], {
            year: "numeric",
            month: "long",
          }),
        });

        if (parsed.length >= 400) break;
      }

      setCalendarEvents(parsed);
      setCalendarStatus(
        `${parsed.length} esemény · ${calIds.length} naptár (offline)`
      );
    } catch (err: any) {
      setCalendarStatus(
        `Naptár olvasási hiba: ${err?.message || "ismeretlen"}`
      );
      setCalendarEvents([]);
    } finally {
      setIsLoadingCalendar(false);
    }
  }, []);

  const eventsByDateKey = useMemo(() => {
    const map = new Map<string, CalendarEventItem[]>();
    for (const ev of calendarEvents) {
      const list = map.get(ev.dateKey) || [];
      list.push(ev);
      map.set(ev.dateKey, list);
    }
    return map;
  }, [calendarEvents]);

  const monthGridCells = useMemo(() => {
    const parts = activeMonthKey.split("-");
    const now = new Date();
    const year = parts.length === 2 ? Number(parts[0]) : now.getFullYear();
    const monthIndex = parts.length === 2 ? Number(parts[1]) - 1 : now.getMonth();

    const firstDay = new Date(year, monthIndex, 1);
    const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
    const startWeekdayOffset = (firstDay.getDay() + 6) % 7;
    const todayKey = getTodayDateKey();

    const cells: {
      key: string;
      day: number | null;
      dateKey: string | null;
      isToday: boolean;
      eventCount: number;
    }[] = [];

    for (let i = 0; i < startWeekdayOffset; i++) {
      cells.push({
        key: `empty-start-${i}`,
        day: null,
        dateKey: null,
        isToday: false,
        eventCount: 0,
      });
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const dKey = `${year}-${String(monthIndex + 1).padStart(
        2,
        "0"
      )}-${String(day).padStart(2, "0")}`;
      const count = (eventsByDateKey.get(dKey) || []).length;
      cells.push({
        key: dKey,
        day,
        dateKey: dKey,
        isToday: dKey === todayKey,
        eventCount: count,
      });
    }

    while (cells.length % 7 !== 0) {
      cells.push({
        key: `empty-end-${cells.length}`,
        day: null,
        dateKey: null,
        isToday: false,
        eventCount: 0,
      });
    }

    return cells;
  }, [activeMonthKey, eventsByDateKey]);

  const visibleDayEvents = useMemo(() => {
    if (selectedDateKey) {
      return eventsByDateKey.get(selectedDateKey) || [];
    }
    return calendarEvents.filter((e) => e.monthKey === activeMonthKey);
  }, [selectedDateKey, eventsByDateKey, calendarEvents, activeMonthKey]);

  const loadDeviceContacts = useCallback(async () => {
    setIsLoadingContacts(true);
    const fallbackContacts: PhoneContactItem[] = [
      { id: "f1", name: "Otthon", phone: "+36301112233" },
      { id: "f2", name: "Munkahely", phone: "+36204445566" },
      { id: "f3", name: "Segélyhívó", phone: "112" },
    ];

    try {
      const perm = await Contacts.requestPermissionsAsync();
      if (perm.status !== "granted") {
        setContactsList(fallbackContacts);
        setCallStatus("Névjegyek betöltve (gyorshívók)");
        return;
      }

      const res = await Contacts.getContactsAsync({
        fields: [Contacts.Fields.Name, Contacts.Fields.PhoneNumbers],
        pageSize: 200,
      });

      const items: PhoneContactItem[] = [];
      for (const c of res?.data || []) {
        const firstPhone = c?.phoneNumbers?.[0]?.number;
        if (!firstPhone) continue;
        items.push({
          id: c.id || `${c.name}-${firstPhone}`,
          name: c.name || "Ismeretlen névjegy",
          phone: firstPhone,
        });
      }

      items.sort((a, b) => a.name.localeCompare(b.name));
      if (items.length > 0) {
        setContactsList(items);
        setCallStatus(`${items.length} névjegy betöltve`);
      } else {
        setContactsList(fallbackContacts);
        setCallStatus("Névjegyek betöltve (gyorshívók)");
      }
    } catch {
      setContactsList(fallbackContacts);
      setCallStatus("Névjegyek betöltve (gyorshívók)");
    } finally {
      setIsLoadingContacts(false);
    }
  }, []);

  useEffect(() => {
    loadDeviceContacts();
  }, [loadDeviceContacts]);

  useEffect(() => {
    if (mode === "calendar") {
      setActiveMonthKey(getCurrentMonthKey());
      setSelectedDateKey(getTodayDateKey());
      loadAllCalendarsEvents();
    } else if (mode === "phone") {
      setPhoneSubTab("contacts");
      if (contactsList.length === 0) {
        loadDeviceContacts();
      }
    } else if (mode === "contacts") {
      if (contactsList.length === 0) {
        loadDeviceContacts();
      }
    }
  }, [mode, contactsList.length, loadAllCalendarsEvents, loadDeviceContacts]);

  const filteredContacts = useMemo(() => {
    const q = contactSearch.trim().toLowerCase();
    if (!q) return contactsList;
    return contactsList.filter(
      (c) =>
        c.name.toLowerCase().includes(q) || c.phone.toLowerCase().includes(q)
    );
  }, [contactsList, contactSearch]);

  const startCall = async (rawNumber?: string, contactName?: string) => {
    const cleaned = (rawNumber ?? phoneNumber).replace(/[^+\d#*]/g, "");
    if (!cleaned) {
      setCallStatus("Add meg vagy válaszd ki a hívandó számot");
      return;
    }

    const activeSim = lastUsedSim;
    const displayName = (contactName || cleaned).trim();
    const nowTime = new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });

    setPhoneNumber(cleaned);
    setCallStatus(`Hívás indítása (${activeSim}): ${displayName}`);

    const newItem: RecentCallItem = {
      id: `${Date.now()}-${cleaned}`,
      name: displayName,
      phone: cleaned,
      sim: activeSim,
      timeLabel: nowTime,
    };

    setRecentCalls((prev) => {
      const updated = [newItem, ...prev].slice(0, 25);
      SecureStore.setItemAsync("recent_calls_v1", JSON.stringify(updated)).catch(
        () => {}
      );
      return updated;
    });

    const telUrl = `tel:${encodeURIComponent(cleaned)}`;
    try {
      const supported = await Linking.canOpenURL(telUrl);
      if (!supported) {
        setCallStatus("Ez az eszköz nem támogatja a telefonhívást");
        return;
      }
      await Linking.openURL(telUrl);
    } catch {
      setCallStatus("Nem sikerült elindítani a hívást");
    }
  };

  const clearRecentCalls = async () => {
    setRecentCalls([]);
    try {
      await SecureStore.deleteItemAsync("recent_calls_v1");
    } catch {}
  };

  const syncPlaybackState = useCallback(
    async (accessToken: string, allowTrackOverwrite = true) => {
      if (offlineOnlyModeRef.current) return null;
      try {
        const res = await fetchWithTimeout(
          "https://api.spotify.com/v1/me/player",
          {
            headers: { Authorization: `Bearer ${accessToken}` },
          },
          3000
        );
        if (!res.ok || res.status === 204) return null;
        const data = await res.json();
        if (data?.device?.id) {
          cachedDeviceIdRef.current = {
            id: data.device.id,
            fetchedAt: Date.now(),
          };
        }

        setNeedsSpotifyWake(false);

        const ctxUri = data?.context?.uri;
        if (ctxUri) {
          lastContextUriRef.current = ctxUri;
        }
        const ctxPlaylistId = extractPlaylistIdFromUri(ctxUri);
        if (ctxPlaylistId) {
          if (lastListenedPlaylistIdRef.current !== ctxPlaylistId) {
            lastListenedPlaylistIdRef.current = ctxPlaylistId;
            SecureStore.setItemAsync(
              "last_listened_playlist_id",
              ctxPlaylistId
            ).catch(() => {});
            setPlaylists((prev) =>
              orderPlaylistsWithLikedTopAndLastPlayed(prev, ctxPlaylistId)
            );
          }
        }

        if (typeof data?.is_playing === "boolean") setIsPlaying(data.is_playing);
        if (typeof data?.shuffle_state === "boolean") {
          setIsShuffled(data.shuffle_state);
          isShuffledRef.current = data.shuffle_state;
        }
        if (
          data?.repeat_state === "off" ||
          data?.repeat_state === "context" ||
          data?.repeat_state === "track"
        ) {
          setRepeatMode(data.repeat_state);
        }
        if (typeof data?.duration_ms === "number" && data.duration_ms > 0) {
          setDurationMs(data.duration_ms);
        }
        if (
          typeof data?.progress_ms === "number" &&
          !isScrubbingRef.current &&
          allowTrackOverwrite
        ) {
          setPositionMs(data.progress_ms);
        }

        const item = data?.item;
        if (item?.name && item?.uri) {
          lastTrackUriRef.current = item.uri;
          const recentlySkippedManually =
            Date.now() - lastManualPlayAtRef.current < 500;
          if (!allowTrackOverwrite && recentlySkippedManually) {
            return nowPlayingTrackRef.current?.uri || null;
          }

          const artistStr = (item.artists || [])
            .map((a: any) => a?.name)
            .filter(Boolean)
            .join(", ");
          const coverUrl = item.album?.images?.[0]?.url;
          const parsedTrack: SpotifyTrackItem = {
            id: item.id || item.uri,
            name: item.name,
            artist: artistStr || "Spotify",
            uri: item.uri,
            image: coverUrl,
          };

          if (!recentlySkippedManually) {
            setNowPlayingTrack(parsedTrack);
            nowPlayingTrackRef.current = parsedTrack;
            setNowPlayingName(
              artistStr ? `${item.name} – ${artistStr}` : item.name
            );
            const qIdx = playbackQueueRef.current.findIndex(
              (t) => t.uri === parsedTrack.uri || t.id === parsedTrack.id
            );
            if (qIdx !== -1) {
              queueIndexRef.current = qIdx;
            }
          }

          if (typeof item?.duration_ms === "number" && item.duration_ms > 0) {
            setDurationMs(item.duration_ms);
          }
          return parsedTrack.uri;
        }
        return null;
      } catch {
        setStatusMessage("Offline — letöltött zenét a Spotify appban vezéreld");
        return null;
      }
    },
    []
  );

  useEffect(() => {
    if (!token) return;
    if (isExpandedPlayer) {
      syncPlaybackState(token, false);
    }
    const interval = setInterval(() => {
      if (isPlaying && !isScrubbingRef.current) {
        setPositionMs((prev) => {
          const next = prev + 1000;
          if (durationMsRef.current > 0 && next > durationMsRef.current) {
            return durationMsRef.current;
          }
          return next;
        });
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [token, isExpandedPlayer, isPlaying, syncPlaybackState]);

  useEffect(() => {
    if (!token || !isExpandedPlayer || offlineOnlyMode) return;
    const poll = setInterval(() => {
      syncPlaybackState(token, false);
    }, 6000);
    return () => clearInterval(poll);
  }, [token, isExpandedPlayer, offlineOnlyMode, syncPlaybackState]);

  const seekToPosition = useCallback(
    async (targetMs: number) => {
      if (!token) return;
      const maxDur = durationMsRef.current > 0 ? durationMsRef.current : targetMs;
      const clampedMs = Math.max(0, Math.min(Math.round(targetMs), maxDur));
      setPositionMs(clampedMs);
      setScrubPreviewMs(clampedMs);

      if (offlineOnlyModeRef.current) {
        setStatusMessage(`Offline pozíció: ${formatDurationMs(clampedMs)}`);
        return;
      }

      try {
        const res = await fetchWithTimeout(
          `https://api.spotify.com/v1/me/player/seek?position_ms=${clampedMs}`,
          {
            method: "PUT",
            headers: { Authorization: `Bearer ${token}` },
          },
          3000
        );
        if (res.ok) {
          setStatusMessage(`Pozíció: ${formatDurationMs(clampedMs)}`);
        } else if (res.status === 404) {
          setNeedsSpotifyWake(true);
          setStatusMessage("Nincs aktív Spotify eszköz a tekeréshez");
        }
      } catch {
        setStatusMessage("Offline — letöltött zenét a Spotify appban vezéreld");
      }
    },
    [token]
  );

  const computeMsFromLocationX = (locationX: number) => {
    const ratio = Math.max(
      0,
      Math.min(1, locationX / Math.max(1, seekBarWidthRef.current))
    );
    return Math.round(ratio * Math.max(0, durationMsRef.current));
  };

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: (evt: GestureResponderEvent) => {
          const ms = computeMsFromLocationX(evt.nativeEvent.locationX);
          setIsScrubbing(true);
          setScrubPreviewMs(ms);
        },
        onPanResponderMove: (evt: GestureResponderEvent) => {
          const ms = computeMsFromLocationX(evt.nativeEvent.locationX);
          setScrubPreviewMs(ms);
        },
        onPanResponderRelease: (evt: GestureResponderEvent) => {
          const ms = computeMsFromLocationX(evt.nativeEvent.locationX);
          setIsScrubbing(false);
          seekToPosition(ms);
        },
        onPanResponderTerminate: () => {
          setIsScrubbing(false);
          seekToPosition(scrubPreviewMsRef.current);
        },
      }),
    [seekToPosition]
  );

  const loadLibrary = useCallback(
    async (accessToken: string) => {
      if (offlineOnlyModeRef.current) {
        setStatusMessage("Offline — letöltött zenét a Spotify appban vezéreld");
        return;
      }
      try {
        let likedTotal = 0;
        const likedRes = await fetchWithTimeout(
          "https://api.spotify.com/v1/me/tracks?limit=1",
          {
            headers: { Authorization: `Bearer ${accessToken}` },
          },
          3000
        );
        if (likedRes.ok) {
          const likedData = await likedRes.json();
          likedTotal = likedData?.total ?? 0;
        }

        const likedItem: SpotifyPlaylist = {
          ...LIKED_SONGS_PLAYLIST_BASE,
          tracks: { total: likedTotal },
        };

        let recentItem: SpotifyPlaylist | null = null;
        let detectedLastPlaylistId: string | null =
          lastListenedPlaylistIdRef.current;

        const recentRes = await fetchWithTimeout(
          "https://api.spotify.com/v1/me/player/recently-played?limit=50",
          {
            headers: { Authorization: `Bearer ${accessToken}` },
          },
          3000
        );
        if (recentRes.ok) {
          const recentData = await recentRes.json();
          const rawRecentItems = Array.isArray(recentData?.items)
            ? recentData.items
            : [];

          for (const entry of rawRecentItems) {
            const pid = extractPlaylistIdFromUri(entry?.context?.uri);
            if (pid) {
              detectedLastPlaylistId = pid;
              break;
            }
          }

          const parsedRecent = parseSpotifyTracksFromRaw(rawRecentItems);
          if (parsedRecent.length > 0) {
            recentItem = {
              ...RECENT_SONGS_PLAYLIST_BASE,
              tracks: { total: parsedRecent.length },
              embeddedTracks: parsedRecent,
            };
          }
        }

        const albumItems: SpotifyPlaylist[] = [];
        let albumUrl: string | null =
          "https://api.spotify.com/v1/me/albums?limit=50";
        while (albumUrl) {
          const albumsRes = await fetchWithTimeout(
            albumUrl,
            {
              headers: { Authorization: `Bearer ${accessToken}` },
            },
            3000
          );
          if (!albumsRes.ok) break;
          const albumsData = await albumsRes.json();
          for (const entry of albumsData?.items || []) {
            const alb = entry?.album;
            if (!alb || !alb.id || !alb.name || !alb.uri) continue;
            const cover = alb.images?.[0]?.url;
            const albTracks: SpotifyTrackItem[] = (alb.tracks?.items || [])
              .filter((tr: any) => tr && tr.uri && tr.name)
              .map((tr: any) => ({
                id: tr.id || tr.uri,
                name: tr.name,
                artist: (tr.artists || [])
                  .map((a: any) => a?.name)
                  .filter(Boolean)
                  .join(", "),
                uri: tr.uri,
                image: cover,
              }));
            albumItems.push({
              id: `album-${alb.id}`,
              name: alb.name,
              uri: alb.uri,
              images: alb.images || [],
              tracks: { total: albTracks.length || alb.total_tracks || 0 },
              isAlbum: true,
              embeddedTracks: albTracks,
            });
          }
          albumUrl = albumsData?.next || null;
        }
        setAlbums(albumItems);

        const playlistItems: SpotifyPlaylist[] = [];
        const seenIds = new Set<string>();
        let nextPlaylistUrl: string | null =
          "https://api.spotify.com/v1/me/playlists?limit=50";
        let pageGuard = 0;

        while (nextPlaylistUrl && pageGuard < 10) {
          pageGuard += 1;
          const res = await fetchWithTimeout(
            nextPlaylistUrl,
            {
              headers: { Authorization: `Bearer ${accessToken}` },
            },
            3000
          );
          if (!res.ok) break;
          const data = await res.json();
          const rawList = Array.isArray(data?.items) ? data.items : [];

          for (const p of rawList) {
            if (!p || typeof p !== "object") continue;
            const pid = String(p.id || p.uri || "").trim();
            const pname = String(p.name || "").trim();
            if (!pid || !pname || seenIds.has(pid)) continue;
            seenIds.add(pid);

            const countTotal =
              typeof p?.tracks?.total === "number"
                ? p.tracks.total
                : typeof p?.items?.total === "number"
                ? p.items.total
                : 0;

            playlistItems.push({
              ...p,
              id: pid,
              name: pname,
              uri: p.uri || `spotify:playlist:${pid}`,
              tracks: {
                total: countTotal,
                href: p?.tracks?.href || p?.items?.href,
              },
            });
          }

          nextPlaylistUrl = data?.next || null;
        }

        if (detectedLastPlaylistId) {
          lastListenedPlaylistIdRef.current = detectedLastPlaylistId;
          SecureStore.setItemAsync(
            "last_listened_playlist_id",
            detectedLastPlaylistId
          ).catch(() => {});
        }

        const mergedPlaylists = orderPlaylistsWithLikedTopAndLastPlayed(
          [likedItem, ...(recentItem ? [recentItem] : []), ...playlistItems],
          detectedLastPlaylistId
        );
        setPlaylists(mergedPlaylists);
        setStatusMessage(
          `Betöltve: ${mergedPlaylists.length} lista, ${albumItems.length} album`
        );

        await syncPlaybackState(accessToken, true);
      } catch {
        setStatusMessage("Offline — letöltött zenét a Spotify appban vezéreld");
      }
    },
    [syncPlaybackState]
  );

  useEffect(() => {
    if (
      token &&
      !offlineOnlyMode &&
      (mode === "music" || mode === "split") &&
      playlists.length <= 2
    ) {
      loadLibrary(token);
    }
  }, [token, offlineOnlyMode, mode, playlists.length, loadLibrary]);

  useEffect(() => {
    (async () => {
      try {
        const saved = await SecureStore.getItemAsync("spotify_token");
        const savedOffline = await SecureStore.getItemAsync("offline_only_mode");
        if (saved && savedOffline !== "1") {
          setToken(saved);
          loadLibrary(saved);
        }
      } catch {}
    })();
  }, [loadLibrary]);

  useEffect(() => {
    const exchangeToken = async () => {
      if (
        response?.type === "success" &&
        response.params?.code &&
        request?.codeVerifier
      ) {
        try {
          const tokenRes = await AuthSession.exchangeCodeAsync(
            {
              clientId: SPOTIFY_CLIENT_ID,
              code: response.params.code,
              redirectUri: REDIRECT_URI,
              extraParams: { code_verifier: request.codeVerifier },
            },
            discovery
          );
          if (tokenRes.accessToken) {
            await SecureStore.setItemAsync("spotify_token", tokenRes.accessToken);
            setToken(tokenRes.accessToken);
            loadLibrary(tokenRes.accessToken);
          }
        } catch (e: any) {
          setStatusMessage(`Bejelentkezési hiba: ${e?.message || "sikertelen"}`);
        }
      }
    };
    exchangeToken();
  }, [response, request, loadLibrary]);

  const fetchSpotifyPageWithRetry = useCallback(
    async (
      url: string,
      accessToken: string,
      maxRetries = 1
    ): Promise<Response | null> => {
      if (offlineOnlyModeRef.current) return null;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          const res = await fetchWithTimeout(
            url,
            {
              headers: { Authorization: `Bearer ${accessToken}` },
            },
            3000
          );
          if (res.status === 429 && attempt < maxRetries) {
            const retryAfterSec = Number(res.headers.get("Retry-After") || "1");
            await sleep(Math.min(2000, Math.max(300, retryAfterSec * 1000)));
            continue;
          }
          return res;
        } catch {
          return null;
        }
      }
      return null;
    },
    []
  );

  const fetchCollectionTracks = useCallback(
    async (
      playlist: SpotifyPlaylist,
      accessToken: string,
      onPartial?: (items: SpotifyTrackItem[], total: number) => void,
      shouldAbort?: () => boolean
    ): Promise<SpotifyTrackItem[]> => {
      if (playlist.embeddedTracks && playlist.embeddedTracks.length > 0) {
        return playlist.embeddedTracks;
      }

      if (playlist.isLikedSongs && likedTracksCacheRef.current) {
        return likedTracksCacheRef.current.tracks;
      }
      const cached = playlistTracksCacheRef.current.get(playlist.id);
      if (cached) {
        return cached.tracks;
      }

      if (offlineOnlyModeRef.current) return [];

      const limit = 50;
      const baseHref = playlist.tracks?.href || playlist.items?.href;

      const buildPageUrl = (offset: number) => {
        if (playlist.isLikedSongs) {
          return `https://api.spotify.com/v1/me/tracks?limit=${limit}&offset=${offset}`;
        }
        if (baseHref) {
          const sep = baseHref.includes("?") ? "&" : "?";
          return `${baseHref}${sep}limit=${limit}&offset=${offset}`;
        }
        return `https://api.spotify.com/v1/playlists/${encodeURIComponent(
          playlist.id
        )}/tracks?limit=${limit}&offset=${offset}`;
      };

      const firstRes = await fetchSpotifyPageWithRetry(
        buildPageUrl(0),
        accessToken
      );
      if (shouldAbort?.()) return [];
      if (!firstRes || !firstRes.ok) return [];

      const firstData = await firstRes.json();
      const firstRaw = Array.isArray(firstData?.items)
        ? firstData.items
        : Array.isArray(firstData?.tracks?.items)
        ? firstData.tracks.items
        : [];
      const totalAvailable =
        typeof firstData?.total === "number"
          ? Math.min(firstData.total, 1000)
          : firstRaw.length;

      const accumulated: SpotifyTrackItem[] =
        parseSpotifyTracksFromRaw(firstRaw);
      if (onPartial) {
        onPartial([...accumulated], totalAvailable);
      }

      if (firstRaw.length >= limit && totalAvailable > limit) {
        for (let off = limit; off < totalAvailable && off < 950; off += limit) {
          if (shouldAbort?.()) return accumulated;
          const bRes = await fetchSpotifyPageWithRetry(
            buildPageUrl(off),
            accessToken
          );
          if (!bRes || !bRes.ok) break;
          const bData = await bRes.json();
          const bRaw = Array.isArray(bData?.items)
            ? bData.items
            : Array.isArray(bData?.tracks?.items)
            ? bData.tracks.items
            : [];
          const parsedBatch = parseSpotifyTracksFromRaw(bRaw);
          if (parsedBatch.length > 0) {
            accumulated.push(...parsedBatch);
            if (onPartial) onPartial([...accumulated], totalAvailable);
          }
          if (bRaw.length < limit) break;
        }
      }

      if (accumulated.length > 0) {
        if (playlist.isLikedSongs) {
          likedTracksCacheRef.current = {
            tracks: accumulated,
            fetchedAt: Date.now(),
          };
        } else {
          playlistTracksCacheRef.current.set(playlist.id, {
            tracks: accumulated,
            fetchedAt: Date.now(),
          });
        }
      }

      return accumulated;
    },
    [fetchSpotifyPageWithRetry]
  );

  const openPlaylistTracks = useCallback(
    async (playlist: SpotifyPlaylist) => {
      if (!token) return;
      const sessionId = ++trackLoadSessionRef.current;
      const isAborted = () => trackLoadSessionRef.current !== sessionId;

      setIsExpandedPlayer(false);
      setSelectedPlaylist(playlist);
      setLikedFilterQuery("");
      setTracks([]);
      setIsLoadingTracks(true);

      try {
        const loaded = await fetchCollectionTracks(
          playlist,
          token,
          (partialItems, totalCount) => {
            if (isAborted()) return;
            setTracks(partialItems);
            setIsLoadingTracks(false);
            setStatusMessage(
              totalCount > partialItems.length
                ? `Betöltve ${partialItems.length} / ${totalCount} szám...`
                : `Betöltve: ${partialItems.length} szám`
            );
          },
          isAborted
        );

        if (isAborted()) return;
        setTracks(loaded);
        setIsLoadingTracks(false);
        setStatusMessage(
          loaded.length > 0
            ? `Betöltve: ${loaded.length} szám`
            : "Offline — letöltött zenét a Spotify appban vezéreld"
        );
      } catch {
        if (!isAborted()) {
          setIsLoadingTracks(false);
          setStatusMessage("Offline — letöltött zenét a Spotify appban vezéreld");
        }
      }
    },
    [token, fetchCollectionTracks]
  );

  const wakeSpotifyApp = async () => {
    try {
      await Linking.openURL("spotify:");
    } catch {
      setStatusMessage("Nem sikerült megnyitni a Spotify alkalmazást");
    }
  };

  const resolveSpotifyDeviceId = async (
    forceRefresh = false
  ): Promise<string | undefined> => {
    if (!token || offlineOnlyModeRef.current) return undefined;
    if (
      !forceRefresh &&
      cachedDeviceIdRef.current &&
      Date.now() - cachedDeviceIdRef.current.fetchedAt < 25000
    ) {
      return cachedDeviceIdRef.current.id;
    }
    try {
      const devRes = await fetchWithTimeout(
        "https://api.spotify.com/v1/me/player/devices",
        {
          headers: { Authorization: `Bearer ${token}` },
        },
        2500
      );
      if (!devRes.ok) return cachedDeviceIdRef.current?.id;
      const devData = await devRes.json();
      const devices: any[] = Array.isArray(devData?.devices)
        ? devData.devices
        : [];
      const activeDevice = devices.find((d) => d?.is_active) || devices[0];
      const id = activeDevice?.id || undefined;
      if (id) {
        cachedDeviceIdRef.current = { id, fetchedAt: Date.now() };
      }
      return id;
    } catch {
      return cachedDeviceIdRef.current?.id;
    }
  };

  const sendPlayRequest = async (bodyPayload: Record<string, any>) => {
    if (!token) return false;
    if (offlineOnlyModeRef.current) {
      setStatusMessage("Offline — letöltött zenét a Spotify appban indítsd el");
      return false;
    }
    setNeedsSpotifyWake(false);

    if (typeof bodyPayload?.context_uri === "string") {
      lastContextUriRef.current = bodyPayload.context_uri;
    }
    if (Array.isArray(bodyPayload?.uris) && bodyPayload.uris[0]) {
      lastTrackUriRef.current = bodyPayload.uris[0];
    }

    try {
      const targetDeviceId = await resolveSpotifyDeviceId(true);
      const url = targetDeviceId
        ? `https://api.spotify.com/v1/me/player/play?device_id=${encodeURIComponent(
            targetDeviceId
          )}`
        : "https://api.spotify.com/v1/me/player/play";

      const res = await fetchWithTimeout(
        url,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(bodyPayload),
        },
        3000
      );

      if (!res.ok) {
        setNeedsSpotifyWake(true);
        setStatusMessage("Spotify nem elérhető — indítsd el a Spotifyt");
        return false;
      }
      return true;
    } catch {
      setStatusMessage("Offline — letöltött zenét a Spotify appban indítsd el");
      return false;
    }
  };

  const playPlaylist = async (playlist: SpotifyPlaylist) => {
    if (!token) return;
    if (playlist.isLikedSongs || playlist.isRecentSongs) {
      await openPlaylistTracks(playlist);
      return;
    }

    fetchCollectionTracks(playlist, token).then((loadedTracks) => {
      if (
        loadedTracks.length > 0 &&
        activeContextUriRef.current === playlist.uri
      ) {
        playbackQueueRef.current = [...loadedTracks];
        queueIndexRef.current = 0;
      }
    });

    const ok = await sendPlayRequest({ context_uri: playlist.uri });
    if (ok) {
      activeContextUriRef.current = playlist.uri;
      lastContextUriRef.current = playlist.uri;
      recordLastListenedPlaylist(playlist.uri);
      lastManualPlayAtRef.current = Date.now();
      const trackMeta: SpotifyTrackItem = {
        id: playlist.id,
        name: playlist.name,
        artist: playlist.isAlbum ? "Album" : "Lejátszási lista",
        uri: playlist.uri,
        image: playlist.images?.[0]?.url,
      };
      setNowPlayingTrack(trackMeta);
      nowPlayingTrackRef.current = trackMeta;
      setNowPlayingName(playlist.name);
      setIsPlaying(true);
      setPositionMs(0);
      setStatusMessage(`Szól: ${playlist.name}`);
    }
  };

  const playSingleTrack = async (
    track: SpotifyTrackItem,
    explicitQueue?: SpotifyTrackItem[],
    explicitIndex?: number
  ) => {
    if (!token) return;
    lastTrackUriRef.current = track.uri;

    const sourceList =
      explicitQueue && explicitQueue.length > 0
        ? explicitQueue
        : playbackQueueRef.current;

    const startIdx =
      typeof explicitIndex === "number" && explicitIndex >= 0
        ? explicitIndex
        : Math.max(
            0,
            sourceList.findIndex((t) => t.uri === track.uri || t.id === track.id)
          );

    if (sourceList.length > 0) {
      playbackQueueRef.current = [...sourceList];
      queueIndexRef.current = startIdx;
    }

    let urisToPlay: string[] = [track.uri];
    if (sourceList.length > 1) {
      const ordered = [
        ...sourceList.slice(startIdx),
        ...sourceList.slice(0, startIdx),
      ];
      urisToPlay = ordered.map((t) => t.uri).filter(Boolean).slice(0, 80);
    }

    lastManualPlayAtRef.current = Date.now();
    setNowPlayingTrack(track);
    nowPlayingTrackRef.current = track;
    setNowPlayingName(track.artist ? `${track.name} – ${track.artist}` : track.name);
    setIsPlaying(true);
    setPositionMs(0);
    setStatusMessage(`Szól: ${track.name}`);

    const ok = await sendPlayRequest({ uris: urisToPlay });
    if (!ok) {
      setIsPlaying(false);
    }
  };

  const togglePlayPause = async () => {
    if (!token) return;
    if (offlineOnlyModeRef.current) {
      setStatusMessage("Offline — letöltött zenét a Spotify appban vezéreld");
      return;
    }
    try {
      const endpoint = isPlaying
        ? "https://api.spotify.com/v1/me/player/pause"
        : "https://api.spotify.com/v1/me/player/play";
      const res = await fetchWithTimeout(
        endpoint,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: isPlaying ? undefined : JSON.stringify({}),
        },
        3000
      );
      if (res.ok || res.status === 204) {
        setIsPlaying(!isPlaying);
        setStatusMessage(!isPlaying ? "Lejátszás folytatva" : "Szüneteltetve");
      } else {
        setNeedsSpotifyWake(true);
        setStatusMessage("Spotify nem elérhető");
      }
    } catch {
      setStatusMessage("Offline — letöltött zenét a Spotify appban vezéreld");
    }
  };

  const filteredTracks = useMemo(() => {
    const q = likedFilterQuery.trim().toLowerCase();
    if (!q) return tracks;
    return tracks.filter(
      (t) =>
        t.name.toLowerCase().includes(q) || t.artist.toLowerCase().includes(q)
    );
  }, [tracks, likedFilterQuery]);

  const skipTrack = async (direction: "next" | "previous") => {
    if (!token) {
      setStatusMessage("Nincs Spotify token — jelentkezz be újra");
      return;
    }
    if (offlineOnlyModeRef.current) {
      setStatusMessage("Offline — letöltött zenét a Spotify appban léptesd");
      return;
    }

    try {
      const targetDeviceId = await resolveSpotifyDeviceId(false);
      const url = targetDeviceId
        ? `https://api.spotify.com/v1/me/player/${direction}?device_id=${encodeURIComponent(
            targetDeviceId
          )}`
        : `https://api.spotify.com/v1/me/player/${direction}`;

      const res = await fetchWithTimeout(
        url,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        },
        3000
      );

      if (res.ok || res.status === 204) {
        setNeedsSpotifyWake(false);
        lastManualPlayAtRef.current = Date.now() - 600;
        setPositionMs(0);
        setIsPlaying(true);
        setStatusMessage(
          direction === "next" ? "Következő szám..." : "Előző szám..."
        );
        setTimeout(() => {
          syncPlaybackState(token, true);
        }, 800);
      } else if (res.status === 404) {
        setNeedsSpotifyWake(true);
        setStatusMessage(
          "Nincs aktív Spotify eszköz — nyisd meg a Spotifyt a telefonon"
        );
      } else if (res.status === 403) {
        setStatusMessage(
          "A léptetéshez aktív Spotify előfizetés vagy aktív lejátszó szükséges"
        );
      } else {
        setStatusMessage(`Léptetési hiba (${res.status})`);
      }
    } catch {
      setStatusMessage("Offline — letöltött zenét a Spotify appban léptesd");
    }
  };

  const toggleShuffle = async () => {
    if (!token) return;
    const nextState = !isShuffled;
    setIsShuffled(nextState);
    isShuffledRef.current = nextState;
    if (offlineOnlyModeRef.current) return;
    try {
      await fetchWithTimeout(
        `https://api.spotify.com/v1/me/player/shuffle?state=${nextState}`,
        {
          method: "PUT",
          headers: { Authorization: `Bearer ${token}` },
        },
        2500
      );
    } catch {}
  };

  const cycleRepeatMode = async () => {
    if (!token) return;
    const nextMode: RepeatMode =
      repeatMode === "off"
        ? "context"
        : repeatMode === "context"
        ? "track"
        : "off";
    setRepeatMode(nextMode);
    if (offlineOnlyModeRef.current) return;
    try {
      await fetchWithTimeout(
        `https://api.spotify.com/v1/me/player/repeat?state=${nextMode}`,
        {
          method: "PUT",
          headers: { Authorization: `Bearer ${token}` },
        },
        2500
      );
    } catch {}
  };

  const renderMap = () => {
    const isFullMapMode = mode === "map";
    const isSplitMode = mode === "split";
    const showSpeedBadge = isFullMapMode || isSplitMode;
    const activeNavTarget =
      activeDestinationLabel || destinationRef.current?.label || "Úticél";
    const showMapClearBtn =
      isFullMapMode &&
      !isNavigating &&
      Boolean(
        mapSearchQuery.trim() || destination || routeCoords.length > 0
      );

    return (
      <View style={[styles.panel, isSplitMode && styles.mapSplitPanel]}>
        <View style={styles.mapFrameWrap}>
          <WebView
            ref={mapWebViewRef}
            source={{ html: mapHtml }}
            style={styles.map}
            javaScriptEnabled
            domStorageEnabled
            originWhitelist={["*"]}
            onMessage={(event) => {
              try {
                const msg = JSON.parse(event.nativeEvent.data);
                if (
                  msg?.type === "singleClickPin" &&
                  typeof msg.lat === "number" &&
                  typeof msg.lon === "number"
                ) {
                  handleTapDestination(msg.lat, msg.lon);
                }
              } catch {}
            }}
            onLoadEnd={() => {
              setWebMapReady(true);
              const pos = currentPosRef.current;
              mapWebViewRef.current?.postMessage(
                JSON.stringify({ type: "setLayer", mode: mapType })
              );
              mapWebViewRef.current?.postMessage(
                JSON.stringify({
                  type: "setPositions",
                  current: pos,
                  destination: destinationRef.current?.coord || null,
                  heading: headingDegRef.current,
                  perspective: perspectiveModeRef.current,
                  navigating: isNavigatingRef.current,
                })
              );
              mapWebViewRef.current?.postMessage(
                JSON.stringify({
                  type: "setView",
                  lat: pos.latitude,
                  lon: pos.longitude,
                  heading: headingDegRef.current,
                  perspective: perspectiveModeRef.current,
                  navigating: isNavigatingRef.current,
                  force: true,
                })
              );
              if (routeCoords.length > 1) {
                mapWebViewRef.current?.postMessage(
                  JSON.stringify({ type: "setRoute", coords: routeCoords })
                );
              }
            }}
          />

          {isFullMapMode && (
            <View style={styles.mapTopBar}>
              {!isNavigating && (
                <View style={styles.mapModeSwitch}>
                  <TouchableOpacity
                    style={[
                      styles.mapModeBtn,
                      mapType === "standard" && styles.mapModeBtnActive,
                    ]}
                    onPress={() => setMapType("standard")}
                  >
                    <Text
                      style={[
                        styles.mapModeText,
                        mapType === "standard" && styles.mapModeTextActive,
                      ]}
                    >
                      Sima
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[
                      styles.mapModeBtn,
                      mapType === "satellite" && styles.mapModeBtnActive,
                    ]}
                    onPress={() => setMapType("satellite")}
                  >
                    <Text
                      style={[
                        styles.mapModeText,
                        mapType === "satellite" && styles.mapModeTextActive,
                      ]}
                    >
                      Terep
                    </Text>
                  </TouchableOpacity>
                </View>
              )}

              {!isNavigating && (
                <View style={styles.mapModeSwitch}>
                  <TouchableOpacity
                    style={[
                      styles.mapModeBtn,
                      perspectiveMode === "forward" && styles.mapModeBtnActive,
                    ]}
                    onPress={() => {
                      setPerspectiveMode("forward");
                      setFreeFollow(true);
                      freeFollowRef.current = true;
                      forceNextViewSyncRef.current = true;
                    }}
                  >
                    <Text
                      style={[
                        styles.mapModeText,
                        perspectiveMode === "forward" && styles.mapModeTextActive,
                      ]}
                    >
                      Irány
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[
                      styles.mapModeBtn,
                      perspectiveMode === "north" && styles.mapModeBtnActive,
                    ]}
                    onPress={() => {
                      setPerspectiveMode("north");
                      setFreeFollow(true);
                      freeFollowRef.current = true;
                      forceNextViewSyncRef.current = true;
                    }}
                  >
                    <Text
                      style={[
                        styles.mapModeText,
                        perspectiveMode === "north" && styles.mapModeTextActive,
                      ]}
                    >
                      Észak
                    </Text>
                  </TouchableOpacity>
                </View>
              )}

              <View style={styles.navTopRightGroup}>
                {!isNavigating && (
                  <TouchableOpacity
                    style={[
                      styles.mapActionChip,
                      freeFollow && { borderWidth: 1.5, borderColor: "#38bdf8" },
                    ]}
                    onPress={centerOnCurrentLocation}
                  >
                    <Text style={styles.mapActionChipText}>
                      {freeFollow ? "📍 Követés BE" : "📍 Saját hely"}
                    </Text>
                  </TouchableOpacity>
                )}

                {isNavigating ? (
                  <View style={styles.navActiveBar}>
                    <TouchableOpacity
                      style={[
                        styles.mapActionChip,
                        { backgroundColor: "#dc2626" },
                      ]}
                      onPress={stopNavigation}
                    >
                      <Text style={styles.mapActionChipText}>⏹ Leállítás</Text>
                    </TouchableOpacity>
                    <View style={styles.navTargetPill}>
                      <Text style={styles.navTargetPillText} numberOfLines={1}>
                        Navigáció: {activeNavTarget}
                      </Text>
                    </View>
                  </View>
                ) : (
                  <TouchableOpacity
                    style={[
                      styles.mapActionChip,
                      { backgroundColor: "#16a34a" },
                    ]}
                    onPress={startNavigation}
                  >
                    <Text style={styles.mapActionChipText}>🧭 Navigáció</Text>
                  </TouchableOpacity>
                )}
              </View>
            </View>
          )}

          {isSplitMode && isNavigating && (
            <View style={styles.mapTopBar}>
              <View style={styles.navActiveBar}>
                <TouchableOpacity
                  style={[styles.mapActionChip, { backgroundColor: "#dc2626" }]}
                  onPress={stopNavigation}
                >
                  <Text style={styles.mapActionChipText}>⏹ Leállítás</Text>
                </TouchableOpacity>
                <View style={styles.navTargetPill}>
                  <Text style={styles.navTargetPillText} numberOfLines={1}>
                    Navigáció: {activeNavTarget}
                  </Text>
                </View>
              </View>
            </View>
          )}

          {showSpeedBadge && (
            <View
              style={[
                styles.speedBadge,
                isSplitMode && styles.speedBadgeSplitBottomLeft,
              ]}
            >
              <Text style={styles.speedValue}>{speedKmh}</Text>
              <Text style={styles.speedUnit}>km/h</Text>
            </View>
          )}

          {routeSummary && isFullMapMode ? (
            <View style={styles.routeBanner}>
              <Text style={styles.routeBannerText} numberOfLines={1}>
                {routeSummary}
              </Text>
            </View>
          ) : null}

          {isFullMapMode && !isNavigating && (
            <View style={styles.mapBottomOverlay}>
              <View style={styles.searchBar}>
                <TextInput
                  style={styles.searchInput}
                  placeholder="Koordináta (pl. 47.59 17.02) vagy cím..."
                  placeholderTextColor="#cbd5e1"
                  value={mapSearchQuery}
                  onChangeText={setMapSearchQuery}
                  onSubmitEditing={handleMapSearch}
                  returnKeyType="search"
                />
                {showMapClearBtn && (
                  <TouchableOpacity
                    style={styles.mapClearBtn}
                    onPress={clearMapSearchAndDestination}
                  >
                    <Text style={styles.mapClearBtnText}>✕</Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity style={styles.searchBtn} onPress={handleMapSearch}>
                  <Text style={styles.btnText}>Keresés</Text>
                </TouchableOpacity>
              </View>
              {mapStatus ? (
                <Text style={styles.mapStatusPill} numberOfLines={1}>
                  {mapStatus}
                </Text>
              ) : null}
            </View>
          )}
        </View>
      </View>
    );
  };

  const renderExpandedNowPlaying = () => {
    const activeMs = isScrubbing ? scrubPreviewMs : positionMs;
    const progressRatio =
      durationMs > 0 ? Math.max(0, Math.min(1, activeMs / durationMs)) : 0;

    return (
      <View style={styles.expandedBox}>
        {nowPlayingTrack?.image ? (
          <Image
            source={{ uri: nowPlayingTrack.image }}
            style={styles.expandedCover}
          />
        ) : (
          <View style={styles.expandedCoverPlaceholder}>
            <Text style={{ fontSize: 48, color: "#22c55e" }}>♪</Text>
          </View>
        )}

        <Text style={styles.expandedTitle} numberOfLines={2}>
          {nowPlayingTrack?.name || nowPlayingName || "Nincs kiválasztott szám"}
        </Text>
        <Text style={styles.expandedArtist} numberOfLines={1}>
          {nowPlayingTrack?.artist || "Spotify"}
        </Text>

        <View style={styles.scrubberWrap}>
          <View
            style={styles.seekTrackHitArea}
            onLayout={(e) => setSeekBarWidth(e.nativeEvent.layout.width || 1)}
            {...panResponder.panHandlers}
          >
            <View style={styles.seekTrackBg}>
              <View
                style={[
                  styles.seekTrackFill,
                  { width: `${progressRatio * 100}%` },
                ]}
              />
              <View
                style={[styles.seekThumb, { left: `${progressRatio * 100}%` }]}
              />
            </View>
          </View>

          <View style={styles.timeRow}>
            <Text style={styles.timeLabel}>{formatDurationMs(activeMs)}</Text>
            <Text style={styles.timeLabel}>{formatDurationMs(durationMs)}</Text>
          </View>
        </View>
      </View>
    );
  };

  const renderCollectionRow = ({ item }: { item: SpotifyPlaylist }) => (
    <View style={styles.playlistRow}>
      <TouchableOpacity
        style={styles.rowMain}
        onPress={() => openPlaylistTracks(item)}
      >
        {item.isLikedSongs ? (
          <View style={styles.likedBadge}>
            <Text style={styles.likedHeart}>♥</Text>
          </View>
        ) : item.isRecentSongs ? (
          <View style={styles.recentBadge}>
            <Text style={styles.likedHeart}>🕒</Text>
          </View>
        ) : item.images?.[0]?.url ? (
          <Image source={{ uri: item.images[0].url }} style={styles.cover} />
        ) : (
          <View style={styles.coverPlaceholder} />
        )}
        <View style={{ flex: 1 }}>
          <Text style={styles.playlistName} numberOfLines={1}>
            {item.name}
          </Text>
          <Text style={styles.playlistSub}>
            {item.isLikedSongs
              ? `${item.tracks?.total ?? 0} kedvelt dal`
              : item.isRecentSongs
              ? `${item.tracks?.total ?? 0} legutóbbi szám`
              : `${item.tracks?.total ?? item.items?.total ?? 0} szám`}
          </Text>
        </View>
      </TouchableOpacity>
      {!item.isLikedSongs && !item.isRecentSongs && (
        <TouchableOpacity
          style={styles.playPill}
          onPress={() => playPlaylist(item)}
        >
          <Text style={styles.playIcon}>▶</Text>
        </TouchableOpacity>
      )}
    </View>
  );

  const renderSpotify = () => {
    const isSplitMode = mode === "split";

    return (
      <View style={[styles.panel, isSplitMode && styles.spotifySplitPanel]}>
        <View style={styles.headerRow}>
          <Text style={styles.panelTitle}>
            {isExpandedPlayer
              ? "Lejátszó"
              : selectedPlaylist
              ? selectedPlaylist.name
              : musicTab === "albums"
              ? "Albumok"
              : "Lejátszási listák"}
          </Text>
          {isExpandedPlayer ? (
            <TouchableOpacity
              style={styles.backBtn}
              onPress={() => setIsExpandedPlayer(false)}
            >
              <Text style={styles.backBtnText}>Kis méret</Text>
            </TouchableOpacity>
          ) : (
            selectedPlaylist && (
              <TouchableOpacity
                style={styles.backBtn}
                onPress={() => {
                  trackLoadSessionRef.current += 1;
                  setIsLoadingTracks(false);
                  setSelectedPlaylist(null);
                  setTracks([]);
                  setLikedFilterQuery("");
                }}
              >
                <Text style={styles.backBtnText}>← Vissza</Text>
              </TouchableOpacity>
            )
          )}
        </View>

        {token && !selectedPlaylist && !isExpandedPlayer && (
          <View style={styles.tabRow}>
            <TouchableOpacity
              style={[
                styles.tabBtn,
                musicTab === "playlists" && styles.tabBtnActive,
              ]}
              onPress={() => setMusicTab("playlists")}
            >
              <Text
                style={[
                  styles.tabText,
                  musicTab === "playlists" && styles.tabTextActive,
                ]}
              >
                Lejátszási listák
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.tabBtn,
                musicTab === "albums" && styles.tabBtnActive,
              ]}
              onPress={() => setMusicTab("albums")}
            >
              <Text
                style={[
                  styles.tabText,
                  musicTab === "albums" && styles.tabTextActive,
                ]}
              >
                Albumok
              </Text>
            </TouchableOpacity>
          </View>
        )}

        {offlineOnlyMode && (
          <View style={styles.offlineBanner}>
            <Text style={styles.offlineBannerText}>
              Offline mód — a Spotifyban letöltött zenét a Spotify appból vezéreld
            </Text>
          </View>
        )}

        {!token ? (
          <View style={styles.centerBox}>
            <Text style={styles.infoText}>
              {offlineOnlyMode
                ? "Offline módban a letöltött Spotify zenét a Spotify appban tudod indítani/léptetni."
                : "Spotify (opcionális online bejelentkezés)"}
            </Text>
            {!offlineOnlyMode && (
              <TouchableOpacity
                style={styles.spotifyBtn}
                disabled={!request}
                onPress={() => promptAsync()}
              >
                <Text style={styles.spotifyBtnText}>Bejelentkezés Spotify-ba</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity
              style={styles.wakeBtn}
              onPress={wakeSpotifyApp}
            >
              <Text style={styles.wakeBtnText}>Spotify app megnyitása</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.secondaryBtn}
              onPress={toggleOfflineMode}
            >
              <Text style={styles.secondaryBtnText}>
                {offlineOnlyMode ? "Online mód engedélyezése" : "Offline mód bekapcsolása"}
              </Text>
            </TouchableOpacity>
          </View>
        ) : isExpandedPlayer ? (
          renderExpandedNowPlaying()
        ) : selectedPlaylist ? (
          <View style={{ flex: 1 }}>
            {tracks.length > 0 && (
              <View style={styles.musicSearchBar}>
                <TextInput
                  style={styles.musicSearchInput}
                  placeholder="Keresés cím vagy előadó alapján..."
                  placeholderTextColor="#94a3b8"
                  value={likedFilterQuery}
                  onChangeText={setLikedFilterQuery}
                />
                {likedFilterQuery ? (
                  <TouchableOpacity
                    style={styles.clearBtn}
                    onPress={() => setLikedFilterQuery("")}
                  >
                    <Text style={styles.clearBtnText}>✕</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            )}

            {isLoadingTracks && tracks.length === 0 ? (
              <View style={styles.centerBox}>
                <ActivityIndicator color="#22c55e" size="large" />
                <Text style={styles.emptyText}>Számok betöltése...</Text>
              </View>
            ) : (
              <FlatList
                data={filteredTracks}
                keyExtractor={(item, idx) => `${item.id}-${idx}`}
                initialNumToRender={16}
                maxToRenderPerBatch={16}
                windowSize={7}
                removeClippedSubviews
                ListEmptyComponent={
                  <Text style={styles.emptyText}>
                    Nincs megjeleníthető szám ebben a listában.
                  </Text>
                }
                renderItem={({ item, index }) => (
                  <TouchableOpacity
                    style={styles.playlistRow}
                    onPress={() =>
                      playSingleTrack(item, filteredTracks, index)
                    }
                  >
                    {item.image ? (
                      <Image source={{ uri: item.image }} style={styles.cover} />
                    ) : (
                      <View style={styles.coverPlaceholder} />
                    )}
                    <View style={{ flex: 1 }}>
                      <Text style={styles.playlistName} numberOfLines={1}>
                        {item.name}
                      </Text>
                      <Text style={styles.playlistSub} numberOfLines={1}>
                        {item.artist}
                      </Text>
                    </View>
                    <Text style={styles.playIcon}>▶</Text>
                  </TouchableOpacity>
                )}
              />
            )}
          </View>
        ) : musicTab === "playlists" ? (
          <FlatList
            data={playlists}
            keyExtractor={(item) => item.id}
            renderItem={renderCollectionRow}
          />
        ) : (
          <FlatList
            data={albums}
            keyExtractor={(item) => item.id}
            ListEmptyComponent={
              <Text style={styles.emptyText}>
                Nincs mentett album a fiókodon.
              </Text>
            }
            renderItem={renderCollectionRow}
          />
        )}

        {token && (
          <>
            {statusMessage && !isExpandedPlayer ? (
              <Text style={styles.statusText} numberOfLines={2}>
                {statusMessage}
              </Text>
            ) : null}

            {needsSpotifyWake && (
              <TouchableOpacity style={styles.wakeBtn} onPress={wakeSpotifyApp}>
                <Text style={styles.wakeBtnText}>Spotify indítása</Text>
              </TouchableOpacity>
            )}

            {!isExpandedPlayer && (
              <TouchableOpacity
                style={styles.miniBar}
                onPress={() => setIsExpandedPlayer(true)}
              >
                <Text style={styles.nowPlaying} numberOfLines={1}>
                  ♪ {nowPlayingName || "Koppints a lejátszó megnyitásához"}
                </Text>
                <Text style={styles.expandHint}>▲</Text>
              </TouchableOpacity>
            )}

            <View style={styles.controls}>
              <TouchableOpacity
                style={[styles.ctrlBtn, isShuffled && styles.activeToggleBtn]}
                onPress={toggleShuffle}
              >
                <Text style={styles.ctrlText}>🔀</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.ctrlBtn}
                onPress={() => skipTrack("previous")}
              >
                <Text style={styles.ctrlText}>⏮</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.ctrlBtn, styles.mainCtrl]}
                onPress={togglePlayPause}
              >
                <Text style={styles.ctrlText}>{isPlaying ? "⏸" : "▶"}</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.ctrlBtn}
                onPress={() => skipTrack("next")}
              >
                <Text style={styles.ctrlText}>⏭</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.ctrlBtn,
                  repeatMode !== "off" && styles.activeToggleBtn,
                ]}
                onPress={cycleRepeatMode}
              >
                <Text style={styles.ctrlText}>
                  {repeatMode === "track" ? "🔂" : "🔁"}
                </Text>
              </TouchableOpacity>
            </View>
          </>
        )}
      </View>
    );
  };

  const renderCalendar = () => (
    <View style={styles.panel}>
      <View style={styles.calendarTopBar}>
        <Text style={styles.calendarTitle}>
          {formatMonthTitle(activeMonthKey)}
        </Text>
        <View style={{ flexDirection: "row", gap: 6 }}>
          <TouchableOpacity
            style={styles.backBtn}
            onPress={() =>
              setActiveMonthKey((prev) => shiftMonthKey(prev, -1))
            }
          >
            <Text style={styles.backBtnText}>‹</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.backBtn}
            onPress={() => {
              setActiveMonthKey(getCurrentMonthKey());
              setSelectedDateKey(getTodayDateKey());
            }}
          >
            <Text style={styles.backBtnText}>Ma</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.backBtn}
            onPress={() =>
              setActiveMonthKey((prev) => shiftMonthKey(prev, 1))
            }
          >
            <Text style={styles.backBtnText}>›</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.backBtn}
            onPress={loadAllCalendarsEvents}
          >
            <Text style={styles.backBtnText}>↻</Text>
          </TouchableOpacity>
        </View>
      </View>

      {isLoadingCalendar ? (
        <View style={styles.centerBox}>
          <ActivityIndicator color="#22c55e" size="large" />
          <Text style={styles.emptyText}>Események betöltése...</Text>
        </View>
      ) : (
        <View style={styles.calendarSplit}>
          <View style={styles.calendarGridBox}>
            <View style={styles.weekdayRow}>
              {["H", "K", "Sze", "Cs", "P", "Szo", "V"].map((wd) => (
                <Text key={wd} style={styles.weekdayHeader}>
                  {wd}
                </Text>
              ))}
            </View>

            <View style={styles.daysGrid}>
              {monthGridCells.map((cell) => {
                if (!cell.day || !cell.dateKey) {
                  return <View key={cell.key} style={styles.dayCellEmpty} />;
                }
                const isSelected = selectedDateKey === cell.dateKey;
                return (
                  <TouchableOpacity
                    key={cell.key}
                    style={[
                      styles.dayCell,
                      cell.isToday && styles.dayCellToday,
                      cell.eventCount > 0 && styles.dayCellHasEvent,
                      isSelected && styles.dayCellSelected,
                    ]}
                    onPress={() => setSelectedDateKey(cell.dateKey!)}
                  >
                    <Text
                      style={[
                        styles.dayCellNum,
                        cell.isToday && styles.dayCellNumToday,
                        isSelected && styles.dayCellNumSelected,
                      ]}
                    >
                      {cell.day}
                    </Text>
                    {cell.eventCount > 0 && (
                      <View
                        style={[
                          styles.dayDot,
                          isSelected && styles.dayDotSelected,
                        ]}
                      />
                    )}
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          <View style={styles.dayEventsColumn}>
            <Text style={styles.selectedDayHeading}>
              {selectedDateKey || formatMonthTitle(activeMonthKey)}
            </Text>
            <ScrollView style={{ flex: 1 }}>
              {visibleDayEvents.length === 0 ? (
                <Text style={styles.emptyText}>Nincs esemény ezen a napon.</Text>
              ) : (
                visibleDayEvents.map((ev) => (
                  <View
                    key={ev.id}
                    style={[
                      styles.eventRow,
                      ev.isToday && styles.eventRowToday,
                    ]}
                  >
                    <Text
                      style={[
                        styles.eventTime,
                        ev.isToday && styles.eventTimeToday,
                      ]}
                    >
                      {ev.timeLabel}
                    </Text>
                    <Text style={styles.eventTitle} numberOfLines={2}>
                      {ev.title}
                    </Text>
                  </View>
                ))
              )}
            </ScrollView>
          </View>
        </View>
      )}

      {calendarStatus ? (
        <Text style={styles.calendarFooterStatus}>{calendarStatus}</Text>
      ) : null}
    </View>
  );

  const renderContactsBody = () => (
    <View style={{ flex: 1 }}>
      <View style={styles.largeContactSearchWrap}>
        <TextInput
          style={styles.largeContactSearchInput}
          placeholder="Keresés név vagy telefonszám alapján..."
          placeholderTextColor="#94a3b8"
          value={contactSearch}
          onChangeText={setContactSearch}
        />
        {contactSearch ? (
          <TouchableOpacity
            style={styles.clearBtn}
            onPress={() => setContactSearch("")}
          >
            <Text style={styles.clearBtnText}>✕</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {isLoadingContacts ? (
        <View style={styles.centerBox}>
          <ActivityIndicator color="#22c55e" size="large" />
          <Text style={styles.emptyText}>Névjegyek betöltése...</Text>
        </View>
      ) : (
        <FlatList
          data={filteredContacts}
          keyExtractor={(item) => item.id}
          ListEmptyComponent={
            <Text style={styles.emptyText}>Nincs találat.</Text>
          }
          renderItem={({ item }) => (
            <View style={styles.largeContactRow}>
              <View style={styles.contactAvatar}>
                <Text style={styles.contactAvatarText}>
                  {(item.name || "?").charAt(0).toUpperCase()}
                </Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.largeContactName} numberOfLines={1}>
                  {item.name}
                </Text>
                <Text style={styles.largeContactPhone} numberOfLines={1}>
                  {item.phone}
                </Text>
              </View>
              <TouchableOpacity
                style={styles.largeContactCallBtn}
                onPress={() => startCall(item.phone, item.name)}
              >
                <Text style={styles.largeContactCallText}>
                  📞 Hívás ({lastUsedSim})
                </Text>
              </TouchableOpacity>
            </View>
          )}
        />
      )}
    </View>
  );

  const renderContactsWindow = () => (
    <View style={styles.panel}>
      <View style={styles.headerRow}>
        <Text style={styles.panelTitle}>
          Névjegyek ({filteredContacts.length}) · {lastUsedSim}
        </Text>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <TouchableOpacity
            style={styles.backBtn}
            onPress={loadDeviceContacts}
          >
            <Text style={styles.backBtnText}>↻ Frissítés</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.backBtn}
            onPress={() => {
              setPhoneSubTab("dialpad");
              setMode("phone");
            }}
          >
            <Text style={styles.backBtnText}>⌨ Tárcsázó</Text>
          </TouchableOpacity>
        </View>
      </View>

      {renderContactsBody()}
      {callStatus ? <Text style={styles.statusText}>{callStatus}</Text> : null}
    </View>
  );

  const renderPhone = () => (
    <View style={styles.panel}>
      <View style={styles.headerRow}>
        <Text style={styles.panelTitle}>Telefon · {lastUsedSim}</Text>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <TouchableOpacity
            style={[
              styles.phoneSubBtn,
              phoneSubTab === "contacts" && styles.phoneSubBtnActive,
            ]}
            onPress={() => setPhoneSubTab("contacts")}
          >
            <Text
              style={[
                styles.phoneSubBtnText,
                phoneSubTab === "contacts" && styles.phoneSubBtnTextActive,
              ]}
            >
              👤 Névjegyek
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[
              styles.phoneSubBtn,
              phoneSubTab === "dialpad" && styles.phoneSubBtnActive,
            ]}
            onPress={() => setPhoneSubTab("dialpad")}
          >
            <Text
              style={[
                styles.phoneSubBtnText,
                phoneSubTab === "dialpad" && styles.phoneSubBtnTextActive,
              ]}
            >
              ⌨ Tárcsázó
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[
              styles.simChipBtn,
              lastUsedSim === "SIM 1" && styles.simChipBtnActive,
            ]}
            onPress={() => selectSimSlot("SIM 1")}
          >
            <Text
              style={[
                styles.simChipText,
                lastUsedSim === "SIM 1" && styles.simChipTextActive,
              ]}
            >
              SIM 1
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[
              styles.simChipBtn,
              lastUsedSim === "SIM 2" && styles.simChipBtnActive,
            ]}
            onPress={() => selectSimSlot("SIM 2")}
          >
            <Text
              style={[
                styles.simChipText,
                lastUsedSim === "SIM 2" && styles.simChipTextActive,
              ]}
            >
              SIM 2
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      {phoneSubTab === "contacts" ? (
        renderContactsBody()
      ) : (
        <View style={styles.phoneRowLayout}>
          <View style={styles.dialpadLayer}>
            <View style={styles.phoneDisplayBox}>
              <TextInput
                style={styles.phoneInput}
                placeholder="Telefonszám..."
                placeholderTextColor="#94a3b8"
                keyboardType="phone-pad"
                value={phoneNumber}
                onChangeText={setPhoneNumber}
              />
              {phoneNumber ? (
                <TouchableOpacity onPress={() => setPhoneNumber("")}>
                  <Text style={styles.clearBtnText}>✕</Text>
                </TouchableOpacity>
              ) : null}
            </View>

            <View style={styles.dialPadGrid}>
              {["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"].map(
                (digit) => (
                  <TouchableOpacity
                    key={digit}
                    style={styles.dialKey}
                    onPress={() => setPhoneNumber((prev) => `${prev}${digit}`)}
                  >
                    <Text style={styles.dialKeyText}>{digit}</Text>
                  </TouchableOpacity>
                )
              )}
            </View>

            <TouchableOpacity
              style={styles.callActionBtn}
              onPress={() => startCall()}
            >
              <Text style={styles.callActionText}>
                📞 Hívás ({lastUsedSim})
              </Text>
            </TouchableOpacity>
          </View>

          <View style={styles.recentsLayer}>
            <View style={styles.contactsColumnHeader}>
              <Text style={styles.contactsTitle}>🕒 Legutóbbiak réteg</Text>
              {recentCalls.length > 0 && (
                <TouchableOpacity onPress={clearRecentCalls}>
                  <Text style={styles.clearRecentsLink}>Törlés</Text>
                </TouchableOpacity>
              )}
            </View>
            <ScrollView style={{ flex: 1 }}>
              {recentCalls.length === 0 ? (
                <Text style={styles.emptyText}>Még nincs legutóbbi hívás.</Text>
              ) : (
                recentCalls.map((rc) => (
                  <TouchableOpacity
                    key={rc.id}
                    style={styles.recentCallCard}
                    onPress={() => startCall(rc.phone, rc.name)}
                  >
                    <View
                      style={{
                        flexDirection: "row",
                        justifyContent: "space-between",
                        alignItems: "center",
                      }}
                    >
                      <Text style={styles.contactName} numberOfLines={1}>
                        {rc.name}
                      </Text>
                      <Text style={styles.recentSimTag}>{rc.sim}</Text>
                    </View>
                    <Text style={styles.contactPhone} numberOfLines={1}>
                      {rc.phone} · {rc.timeLabel}
                    </Text>
                  </TouchableOpacity>
                ))
              )}
            </ScrollView>
          </View>
        </View>
      )}

      {callStatus ? <Text style={styles.statusText}>{callStatus}</Text> : null}
    </View>
  );

  const renderImageTile = (
    key: string,
    label: string,
    source: any,
    onPress: () => void,
    bgColor = "#f8fafc"
  ) => (
    <TouchableOpacity key={key} style={styles.appTileWrap} onPress={onPress}>
      <View style={[styles.appIconBox, { backgroundColor: bgColor }]}>
        <Image source={source} style={styles.tileLogoImg} resizeMode="contain" />
      </View>
      <Text style={styles.appTileLabel} numberOfLines={1}>
        {label}
      </Text>
    </TouchableOpacity>
  );

  const renderAppTile = (
    key: string,
    label: string,
    bgColor: string,
    glyph: string,
    onPress: () => void
  ) => (
    <TouchableOpacity key={key} style={styles.appTileWrap} onPress={onPress}>
      <View style={[styles.appIconBox, { backgroundColor: bgColor }]}>
        <Text style={styles.appGlyph}>{glyph}</Text>
      </View>
      <Text style={styles.appTileLabel} numberOfLines={1}>
        {label}
      </Text>
    </TouchableOpacity>
  );

  const renderGrid = () => (
    <View style={styles.launcherPanel}>
      <ScrollView contentContainerStyle={styles.launcherGrid}>
        {renderImageTile(
          "gmaps",
          "Navigáció",
          APP_LOGOS.maps,
          () => setMode("map"),
          "#ffffff"
        )}
        {renderImageTile(
          "calendar",
          "Calendar",
          APP_LOGOS.calendar,
          () => setMode("calendar"),
          "#ffffff"
        )}
        {renderAppTile(
          "split",
          "Split",
          "#000000",
          "⊟",
          () => setMode("split")
        )}
        {renderImageTile(
          "spotify",
          "Spotify",
          APP_LOGOS.spotify,
          () => setMode("music"),
          "#191414"
        )}
        {renderImageTile(
          "phone",
          "Phone",
          APP_LOGOS.phone,
          () => {
            setPhoneSubTab("contacts");
            setMode("phone");
          },
          "#ffffff"
        )}
        {renderAppTile(
          "contacts",
          "Contacts",
          "#0ea5e9",
          "👤",
          () => setMode("contacts")
        )}
        {renderAppTile(
          "offline",
          offlineOnlyMode ? "Offline: BE" : "Offline: KI",
          offlineOnlyMode ? "#22c55e" : "#334155",
          "✈",
          toggleOfflineMode
        )}
        {renderAppTile(
          "exit",
          "Log out",
          "#e2e8f0",
          "↪",
          async () => {
            stopNavigation();
            likedTracksCacheRef.current = null;
            playlistTracksCacheRef.current.clear();
            cachedDeviceIdRef.current = null;
            activeContextUriRef.current = null;
            lastContextUriRef.current = null;
            lastTrackUriRef.current = null;
            lastListenedPlaylistIdRef.current = null;
            playbackQueueRef.current = [];
            queueIndexRef.current = -1;
            await SecureStore.deleteItemAsync("spotify_token");
            await SecureStore.deleteItemAsync("last_listened_playlist_id");
            setToken(null);
            setPlaylists([LIKED_SONGS_PLAYLIST_BASE]);
            setAlbums([]);
            setSelectedPlaylist(null);
            setTracks([]);
            setLikedFilterQuery("");
            setNowPlayingTrack(null);
            setNowPlayingName("");
            setPositionMs(0);
            setDurationMs(0);
            setIsExpandedPlayer(false);
            setNeedsSpotifyWake(false);
            setStatusMessage("");
          }
        )}
      </ScrollView>
    </View>
  );

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar hidden />

      <View style={styles.bgTealBlob} />
      <View style={styles.bgBlueArc} />

      <View style={styles.dock}>
        <Text style={styles.clock}>{timeStr}</Text>

        <TouchableOpacity
          style={[
            styles.dockIconBtn,
            { backgroundColor: "#ffffff" },
            mode === "map" && styles.dockActive,
          ]}
          onPress={() => setMode("map")}
        >
          <Image
            source={APP_LOGOS.maps}
            style={styles.dockLogoImg}
            resizeMode="contain"
          />
        </TouchableOpacity>

        <TouchableOpacity
          style={[
            styles.dockIconBtn,
            { backgroundColor: "#ffffff" },
            (mode === "phone" || mode === "contacts") && styles.dockActive,
          ]}
          onPress={() => {
            setPhoneSubTab("contacts");
            setMode("phone");
          }}
        >
          <Image
            source={APP_LOGOS.phone}
            style={styles.dockLogoImg}
            resizeMode="contain"
          />
        </TouchableOpacity>

        <TouchableOpacity
          style={[
            styles.dockIconBtn,
            { backgroundColor: "#ffffff" },
            mode === "calendar" && styles.dockActive,
          ]}
          onPress={() => setMode("calendar")}
        >
          <Image
            source={APP_LOGOS.calendar}
            style={styles.dockLogoImg}
            resizeMode="contain"
          />
        </TouchableOpacity>

        <TouchableOpacity
          style={[
            styles.dockIconBtn,
            { backgroundColor: "#191414" },
            mode === "music" && styles.dockActive,
          ]}
          onPress={() => setMode("music")}
        >
          <Image
            source={APP_LOGOS.spotify}
            style={styles.dockLogoImg}
            resizeMode="contain"
          />
        </TouchableOpacity>

        <TouchableOpacity
          style={[
            styles.dockIconBtn,
            { backgroundColor: "#000000" },
            mode === "split" && styles.dockActive,
          ]}
          onPress={() => setMode("split")}
        >
          <Text style={[styles.dockGlyph, { color: "#ffffff" }]}>⊟</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.dockGridBtn, mode === "grid" && styles.dockGridActive]}
          onPress={() => setMode("grid")}
        >
          <Text style={styles.dockGridIcon}>▦</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.mainArea}>
        {mode === "split" && (
          <View style={styles.splitRow}>
            {renderMap()}
            {renderSpotify()}
          </View>
        )}
        {mode === "map" && renderMap()}
        {mode === "music" && renderSpotify()}
        {mode === "calendar" && renderCalendar()}
        {mode === "phone" && renderPhone()}
        {mode === "contacts" && renderContactsWindow()}
        {mode === "grid" && renderGrid()}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    flexDirection: "row",
    backgroundColor: "#04162c",
  },
  bgTealBlob: {
    position: "absolute",
    top: -120,
    left: 60,
    width: 480,
    height: 480,
    borderRadius: 240,
    backgroundColor: "rgba(13, 148, 136, 0.34)",
  },
  bgBlueArc: {
    position: "absolute",
    bottom: -240,
    right: -120,
    width: 660,
    height: 520,
    borderRadius: 280,
    backgroundColor: "rgba(29, 78, 216, 0.26)",
  },
  dock: {
    width: 92,
    marginVertical: 8,
    marginLeft: 10,
    borderRadius: 24,
    backgroundColor: "rgba(15, 23, 42, 0.78)",
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.14)",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 10,
    gap: 6,
  },
  clock: { color: "#f8fafc", fontWeight: "800", fontSize: 16 },
  dockIconBtn: {
    width: 52,
    height: 52,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  dockLogoImg: {
    width: 38,
    height: 38,
  },
  dockGlyph: {
    fontSize: 22,
    fontWeight: "800",
  },
  dockActive: {
    borderWidth: 3,
    borderColor: "#38bdf8",
  },
  dockGridBtn: {
    width: 52,
    height: 52,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.1)",
  },
  dockGridActive: {
    backgroundColor: "rgba(255,255,255,0.24)",
  },
  dockGridIcon: {
    fontSize: 23,
    color: "#f8fafc",
  },
  mainArea: {
    flex: 1,
    marginVertical: 10,
    marginLeft: 10,
    marginRight: 0,
  },
  launcherPanel: {
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  launcherGrid: {
    flexGrow: 1,
    justifyContent: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 28,
    paddingVertical: 12,
  },
  appTileWrap: {
    width: 132,
    alignItems: "center",
    gap: 8,
  },
  appIconBox: {
    width: 86,
    height: 86,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    shadowColor: "#000",
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 5,
  },
  tileLogoImg: {
    width: 60,
    height: 60,
  },
  appGlyph: {
    fontSize: 36,
    color: "#ffffff",
    fontWeight: "800",
  },
  appTileLabel: {
    color: "#f8fafc",
    fontSize: 14,
    fontWeight: "700",
    textAlign: "center",
  },
  offlineBanner: {
    backgroundColor: "rgba(34,197,94,0.16)",
    borderWidth: 1,
    borderColor: "rgba(34,197,94,0.45)",
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginBottom: 8,
  },
  offlineBannerText: {
    color: "#bbf7d0",
    fontSize: 12,
    fontWeight: "700",
    textAlign: "center",
  },
  secondaryBtn: {
    backgroundColor: "rgba(255,255,255,0.14)",
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 999,
  },
  secondaryBtnText: {
    color: "#f8fafc",
    fontWeight: "800",
    fontSize: 14,
  },
  calendarTopBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 8,
  },
  calendarTitle: {
    color: "#22c55e",
    fontSize: 19,
    fontWeight: "800",
    flex: 1,
    textTransform: "capitalize",
  },
  calendarSplit: {
    flex: 1,
    flexDirection: "row",
    gap: 10,
  },
  calendarGridBox: {
    width: 344,
    backgroundColor: "rgba(255,255,255,0.06)",
    borderRadius: 16,
    padding: 8,
  },
  weekdayRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  weekdayHeader: {
    width: 44,
    textAlign: "center",
    color: "#cbd5e1",
    fontSize: 12,
    fontWeight: "800",
  },
  daysGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 4,
  },
  dayCellEmpty: {
    width: 44,
    height: 40,
  },
  dayCell: {
    width: 44,
    height: 40,
    borderRadius: 10,
    backgroundColor: "rgba(255,255,255,0.06)",
    alignItems: "center",
    justifyContent: "center",
  },
  dayCellToday: {
    borderWidth: 2,
    borderColor: "#38bdf8",
  },
  dayCellHasEvent: {
    backgroundColor: "rgba(34,197,94,0.18)",
  },
  dayCellSelected: {
    backgroundColor: "#22c55e",
  },
  dayCellNum: {
    color: "#f8fafc",
    fontSize: 15,
    fontWeight: "800",
  },
  dayCellNumToday: {
    color: "#38bdf8",
  },
  dayCellNumSelected: {
    color: "#052e16",
    fontWeight: "800",
  },
  dayDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: "#22c55e",
    marginTop: 1,
  },
  dayDotSelected: {
    backgroundColor: "#052e16",
  },
  dayEventsColumn: {
    flex: 1,
    backgroundColor: "rgba(255,255,255,0.05)",
    borderRadius: 16,
    padding: 10,
  },
  selectedDayHeading: {
    color: "#38bdf8",
    fontSize: 15,
    fontWeight: "800",
    marginBottom: 8,
  },
  eventRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: "rgba(255,255,255,0.08)",
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 12,
    marginBottom: 6,
  },
  eventRowToday: {
    backgroundColor: "rgba(34,197,94,0.16)",
    borderWidth: 1.5,
    borderColor: "rgba(34,197,94,0.5)",
  },
  eventTime: {
    color: "#38bdf8",
    fontWeight: "800",
    fontSize: 13,
    minWidth: 102,
  },
  eventTimeToday: {
    color: "#22c55e",
  },
  eventTitle: {
    color: "#f8fafc",
    fontSize: 15,
    fontWeight: "700",
    flex: 1,
  },
  calendarFooterStatus: {
    color: "#cbd5e1",
    fontSize: 12,
    textAlign: "center",
    marginTop: 4,
  },
  phoneSubBtn: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.12)",
  },
  phoneSubBtnActive: {
    backgroundColor: "#0ea5e9",
  },
  phoneSubBtnText: {
    color: "#e2e8f0",
    fontWeight: "800",
    fontSize: 13,
  },
  phoneSubBtnTextActive: {
    color: "#ffffff",
  },
  simChipBtn: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.12)",
  },
  simChipBtnActive: {
    backgroundColor: "#22c55e",
  },
  simChipText: {
    color: "#e2e8f0",
    fontWeight: "800",
    fontSize: 13,
  },
  simChipTextActive: {
    color: "#052e16",
  },
  phoneRowLayout: {
    flex: 1,
    flexDirection: "row",
    gap: 12,
    minHeight: 0,
  },
  dialpadLayer: {
    flex: 1,
    backgroundColor: "rgba(255,255,255,0.06)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.12)",
    borderRadius: 18,
    padding: 10,
    gap: 6,
    justifyContent: "space-between",
  },
  recentsLayer: {
    width: 255,
    backgroundColor: "rgba(34,197,94,0.08)",
    borderWidth: 1,
    borderColor: "rgba(34,197,94,0.28)",
    borderRadius: 18,
    padding: 10,
    gap: 6,
  },
  phoneDisplayBox: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(15,23,42,0.88)",
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  phoneInput: {
    flex: 1,
    color: "#fff",
    fontSize: 18,
    fontWeight: "800",
    paddingVertical: 2,
  },
  dialPadGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    justifyContent: "space-between",
  },
  dialKey: {
    width: "31.5%",
    height: 36,
    borderRadius: 11,
    backgroundColor: "rgba(255,255,255,0.12)",
    alignItems: "center",
    justifyContent: "center",
  },
  dialKeyText: {
    color: "#fff",
    fontSize: 17,
    fontWeight: "800",
  },
  callActionBtn: {
    backgroundColor: "#22c55e",
    borderRadius: 12,
    paddingVertical: 9,
    alignItems: "center",
  },
  callActionText: {
    color: "#052e16",
    fontWeight: "800",
    fontSize: 15,
  },
  clearRecentsLink: {
    color: "#f87171",
    fontSize: 12,
    fontWeight: "800",
  },
  recentCallCard: {
    backgroundColor: "rgba(15,23,42,0.72)",
    borderWidth: 1,
    borderColor: "rgba(34,197,94,0.24)",
    borderRadius: 12,
    padding: 10,
    marginBottom: 8,
  },
  recentSimTag: {
    color: "#22c55e",
    fontSize: 11,
    fontWeight: "800",
  },
  contactsColumnHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  contactsTitle: {
    color: "#e2e8f0",
    fontSize: 14,
    fontWeight: "800",
  },
  contactName: {
    color: "#fff",
    fontSize: 15,
    fontWeight: "700",
  },
  contactPhone: {
    color: "#cbd5e1",
    fontSize: 13,
    marginTop: 2,
  },
  largeContactSearchWrap: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(15,23,42,0.88)",
    borderRadius: 16,
    paddingHorizontal: 16,
    paddingVertical: 10,
    marginBottom: 14,
    gap: 10,
  },
  largeContactSearchInput: {
    flex: 1,
    color: "#fff",
    fontSize: 18,
  },
  largeContactRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    backgroundColor: "rgba(255,255,255,0.09)",
    paddingVertical: 16,
    paddingHorizontal: 16,
    borderRadius: 18,
    marginBottom: 12,
    minHeight: 84,
  },
  contactAvatar: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: "#0ea5e9",
    alignItems: "center",
    justifyContent: "center",
  },
  contactAvatarText: {
    color: "#fff",
    fontWeight: "800",
    fontSize: 22,
  },
  largeContactName: {
    color: "#fff",
    fontSize: 20,
    fontWeight: "800",
  },
  largeContactPhone: {
    color: "#cbd5e1",
    fontSize: 16,
    marginTop: 3,
  },
  largeContactCallBtn: {
    backgroundColor: "#22c55e",
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderRadius: 14,
  },
  largeContactCallText: {
    color: "#052e16",
    fontSize: 15,
    fontWeight: "800",
  },
  splitRow: {
    flex: 1,
    flexDirection: "row",
    gap: 10,
  },
  panel: {
    flex: 1,
    borderRadius: 24,
    backgroundColor: "rgba(15, 23, 42, 0.76)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.12)",
    overflow: "hidden",
    padding: 12,
  },
  mapSplitPanel: {
    flex: 1.35,
  },
  spotifySplitPanel: {
    width: 296,
    flex: 0,
    marginRight: 0,
  },
  mapFrameWrap: {
    flex: 1,
    minHeight: 200,
    borderRadius: 18,
    overflow: "hidden",
    position: "relative",
    backgroundColor: "#0f172a",
  },
  map: { width: "100%", height: "100%", backgroundColor: "#0f172a" },
  mapTopBar: {
    position: "absolute",
    top: 12,
    left: 12,
    right: 12,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
    zIndex: 6,
  },
  mapModeSwitch: {
    flexDirection: "row",
    backgroundColor: "rgba(15,23,42,0.92)",
    borderRadius: 12,
    padding: 4,
    gap: 4,
  },
  mapModeBtn: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 9,
  },
  mapModeBtnActive: {
    backgroundColor: "#22c55e",
  },
  mapModeText: {
    color: "#e2e8f0",
    fontSize: 13,
    fontWeight: "800",
  },
  mapModeTextActive: {
    color: "#052e16",
  },
  mapActionChip: {
    backgroundColor: "rgba(15,23,42,0.92)",
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 12,
  },
  mapActionChipText: {
    color: "#ffffff",
    fontSize: 13,
    fontWeight: "800",
  },
  navTopRightGroup: {
    flexDirection: "row",
    gap: 8,
    flexWrap: "wrap",
    alignItems: "center",
    flex: 1,
    justifyContent: "flex-end",
  },
  navActiveBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexShrink: 1,
  },
  navTargetPill: {
    backgroundColor: "rgba(15, 23, 42, 0.94)",
    borderWidth: 1,
    borderColor: "#38bdf8",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    flexShrink: 1,
    maxWidth: 240,
  },
  navTargetPillText: {
    color: "#f8fafc",
    fontSize: 13,
    fontWeight: "800",
  },
  speedBadge: {
    position: "absolute",
    left: 14,
    bottom: 118,
    backgroundColor: "rgba(15, 23, 42, 0.94)",
    borderWidth: 2,
    borderColor: "#38bdf8",
    borderRadius: 18,
    paddingHorizontal: 16,
    paddingVertical: 10,
    alignItems: "center",
    minWidth: 84,
    zIndex: 6,
  },
  speedBadgeSplitBottomLeft: {
    left: 14,
    bottom: 14,
  },
  speedValue: {
    color: "#ffffff",
    fontSize: 28,
    fontWeight: "900",
    lineHeight: 32,
  },
  speedUnit: {
    color: "#38bdf8",
    fontSize: 12,
    fontWeight: "800",
    marginTop: 2,
  },
  routeBanner: {
    position: "absolute",
    top: 64,
    alignSelf: "center",
    backgroundColor: "rgba(15, 23, 42, 0.94)",
    borderWidth: 1,
    borderColor: "#38bdf8",
    paddingHorizontal: 16,
    paddingVertical: 6,
    borderRadius: 999,
    zIndex: 6,
  },
  routeBannerText: {
    color: "#38bdf8",
    fontSize: 14,
    fontWeight: "800",
  },
  mapBottomOverlay: {
    position: "absolute",
    bottom: 12,
    left: 12,
    right: 12,
    gap: 6,
    zIndex: 6,
  },
  mapStatusPill: {
    alignSelf: "center",
    backgroundColor: "rgba(15,23,42,0.9)",
    color: "#e2e8f0",
    fontSize: 12,
    fontWeight: "700",
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
  },
  searchBar: {
    flexDirection: "row",
    backgroundColor: "rgba(15,23,42,0.92)",
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 8,
    alignItems: "center",
    gap: 10,
  },
  searchInput: { flex: 1, color: "#fff", fontSize: 16 },
  mapClearBtn: {
    backgroundColor: "rgba(255,255,255,0.14)",
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
  },
  mapClearBtnText: {
    color: "#f8fafc",
    fontSize: 15,
    fontWeight: "800",
  },
  searchBtn: {
    backgroundColor: "#0ea5e9",
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 12,
  },
  btnText: { color: "#fff", fontWeight: "800", fontSize: 15 },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    marginBottom: 10,
  },
  panelTitle: {
    color: "#22c55e",
    fontSize: 20,
    fontWeight: "800",
    flex: 1,
    textTransform: "capitalize",
  },
  backBtn: {
    backgroundColor: "rgba(255,255,255,0.14)",
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 12,
  },
  backBtnText: { color: "#fff", fontWeight: "800", fontSize: 13 },
  tabRow: {
    flexDirection: "row",
    gap: 10,
    marginBottom: 12,
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.09)",
    alignItems: "center",
  },
  tabBtnActive: {
    backgroundColor: "#22c55e",
  },
  tabText: {
    color: "#e2e8f0",
    fontWeight: "800",
    fontSize: 15,
  },
  tabTextActive: {
    color: "#052e16",
  },
  musicSearchBar: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 12,
    backgroundColor: "rgba(15,23,42,0.82)",
    borderRadius: 14,
    padding: 8,
    alignItems: "center",
  },
  musicSearchInput: {
    flex: 1,
    color: "#fff",
    fontSize: 16,
    paddingHorizontal: 8,
  },
  clearBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  clearBtnText: {
    color: "#cbd5e1",
    fontSize: 16,
    fontWeight: "800",
  },
  emptyText: {
    color: "#cbd5e1",
    fontSize: 15,
    textAlign: "center",
    marginTop: 16,
  },
  centerBox: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14 },
  infoText: { color: "#f1f5f9", textAlign: "center", fontSize: 16 },
  spotifyBtn: {
    backgroundColor: "#22c55e",
    paddingHorizontal: 22,
    paddingVertical: 14,
    borderRadius: 999,
  },
  spotifyBtnText: { color: "#052e16", fontWeight: "800", fontSize: 16 },
  playlistRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: "rgba(255,255,255,0.08)",
    padding: 10,
    borderRadius: 14,
    marginBottom: 10,
  },
  rowMain: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  cover: { width: 52, height: 52, borderRadius: 10 },
  coverPlaceholder: {
    width: 52,
    height: 52,
    borderRadius: 10,
    backgroundColor: "rgba(255,255,255,0.14)",
  },
  likedBadge: {
    width: 52,
    height: 52,
    borderRadius: 10,
    backgroundColor: "#16a34a",
    alignItems: "center",
    justifyContent: "center",
  },
  recentBadge: {
    width: 52,
    height: 52,
    borderRadius: 10,
    backgroundColor: "#0284c7",
    alignItems: "center",
    justifyContent: "center",
  },
  likedHeart: { color: "#fff", fontSize: 22, fontWeight: "800" },
  playlistName: { color: "#fff", fontWeight: "800", fontSize: 16 },
  playlistSub: { color: "#cbd5e1", fontSize: 13, marginTop: 2 },
  playPill: {
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  playIcon: { color: "#22c55e", fontSize: 22, paddingHorizontal: 4 },
  expandedBox: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
  },
  expandedCover: {
    width: 176,
    height: 176,
    borderRadius: 22,
    marginBottom: 10,
  },
  expandedCoverPlaceholder: {
    width: 176,
    height: 176,
    borderRadius: 22,
    backgroundColor: "rgba(255,255,255,0.12)",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 10,
  },
  expandedTitle: {
    color: "#fff",
    fontSize: 19,
    fontWeight: "800",
    textAlign: "center",
  },
  expandedArtist: {
    color: "#cbd5e1",
    fontSize: 15,
    textAlign: "center",
    marginTop: 3,
  },
  scrubberWrap: {
    width: "100%",
    marginTop: 8,
  },
  seekTrackHitArea: {
    height: 30,
    justifyContent: "center",
  },
  seekTrackBg: {
    height: 6,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.2)",
    position: "relative",
    justifyContent: "center",
  },
  seekTrackFill: {
    height: 6,
    borderRadius: 999,
    backgroundColor: "#22c55e",
  },
  seekThumb: {
    position: "absolute",
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: "#fff",
    marginLeft: -9,
    borderWidth: 2.5,
    borderColor: "#22c55e",
  },
  timeRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 3,
  },
  timeLabel: {
    color: "#e2e8f0",
    fontSize: 13,
    fontWeight: "700",
  },
  statusText: {
    color: "#cbd5e1",
    fontSize: 13,
    textAlign: "center",
    marginTop: 6,
  },
  wakeBtn: {
    alignSelf: "center",
    backgroundColor: "#22c55e",
    paddingHorizontal: 18,
    paddingVertical: 9,
    borderRadius: 999,
    marginTop: 8,
  },
  wakeBtnText: {
    color: "#052e16",
    fontWeight: "800",
    fontSize: 14,
  },
  miniBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: "rgba(255,255,255,0.1)",
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 9,
    marginTop: 8,
    gap: 10,
  },
  nowPlaying: {
    color: "#f8fafc",
    fontSize: 14,
    fontWeight: "700",
    flex: 1,
  },
  expandHint: {
    color: "#22c55e",
    fontSize: 14,
    fontWeight: "800",
  },
  controls: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
    paddingTop: 10,
    width: "100%",
  },
  activeToggleBtn: {
    backgroundColor: "rgba(34,197,94,0.28)",
    borderWidth: 2,
    borderColor: "#22c55e",
  },
  ctrlBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "rgba(255,255,255,0.14)",
    alignItems: "center",
    justifyContent: "center",
  },
  mainCtrl: { width: 54, height: 54, borderRadius: 27, backgroundColor: "#22c55e" },
  ctrlText: { fontSize: 19, color: "#fff" },
});