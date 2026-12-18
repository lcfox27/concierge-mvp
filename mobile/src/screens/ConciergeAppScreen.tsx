import React, { useState, useEffect, useCallback, useRef } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  SafeAreaView,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  FlatList,
  ScrollView,
  Modal,
  Linking,
  StyleSheet,
  ActivityIndicator,
  Alert,
  RefreshControl,
  Platform,
} from 'react-native';
import * as Notifications from 'expo-notifications';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import type { Session } from '@supabase/supabase-js';
import AuthScreen from '../components/auth-screen';
import { supabase } from '../lib/supabase';

const API_BASE_URL = process.env.EXPO_PUBLIC_API_URL || 'https://your-domain.up.railway.app';
const CONTACT_STORAGE_KEY_PREFIX = 'concierge.contact.v1';
const PROVIDER_SETUP_STORAGE_KEY_PREFIX = 'concierge.provider-setup.v1';
const TIME_OPTIONS = [
  '9:00 AM', '9:30 AM', '10:00 AM', '10:30 AM', '11:00 AM', '11:30 AM',
  '12:00 PM', '12:30 PM', '1:00 PM', '1:30 PM', '2:00 PM', '2:30 PM',
  '3:00 PM', '3:30 PM', '4:00 PM', '4:30 PM', '5:00 PM', '5:30 PM',
  '6:00 PM', '6:30 PM', '7:00 PM', '7:30 PM', '8:00 PM', '8:30 PM',
  '9:00 PM',
];

function dateToKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function dateFromKey(key: string): Date | null {
  if (!key) return null;
  const [year, month, day] = key.split('-').map(Number);
  if (!year || !month || !day) return null;
  return new Date(year, month - 1, day);
}

function timeToMinutes(time: string): number | null {
  const match = time.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!match) return null;
  const [, hourText, minuteText, periodText] = match;
  const hour = Number(hourText) % 12 + (periodText.toUpperCase() === 'PM' ? 12 : 0);
  return hour * 60 + Number(minuteText);
}

function minutesToTime(minutes: number): string {
  const normalized = ((minutes % 1440) + 1440) % 1440;
  const hour24 = Math.floor(normalized / 60);
  const hour12 = hour24 % 12 || 12;
  const minute = String(normalized % 60).padStart(2, '0');
  return `${hour12}:${minute} ${hour24 >= 12 ? 'PM' : 'AM'}`;
}

function getFallbackWindow(preferredTime: string, radiusMinutes: number): string {
  const preferredMinutes = timeToMinutes(preferredTime);
  if (preferredMinutes === null) return '';
  return `${minutesToTime(preferredMinutes - radiusMinutes)} - ${minutesToTime(preferredMinutes + radiusMinutes)}`;
}

function getStatusLabel(status: string): string {
  switch (status.toLowerCase()) {
    case 'scheduled': return 'Scheduled';
    case 'calling': return 'Calling';
    case 'retrying': return 'Retrying';
    case 'confirmed': return 'Confirmed';
    case 'completed_unconfirmed':
    case 'failed':
    case 'unavailable':
    case 'voicemail': return 'Needs you';
    case 'cancelled': return 'Cancelled';
    default:
      return status.replace(/_/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
  }
}

export interface BookingRecord {
  id: string;
  user_name: string;
  booking_type: string;
  channel: 'voice' | 'web';
  venue_name: string;
  venue_phone?: string;
  target_url?: string;
  target_date: string;
  preferred_time: string;
  fallback_window: string;
  party_size: number;
  status: string;
  booked_time?: string;
  confirmation_number?: string;
  notes?: string;
  transcript?: string;
  ics_base64?: string;
  trigger_at?: string;
  created_at: string;
}

export interface VenueMatch {
  businessName: string;
  phoneNumber: string;
  formattedAddress: string;
  mapsUrl: string;
}

const CATEGORIES = [
  { label: 'Dining', value: 'reservation' },
  { label: 'Golf Tee Time', value: 'tee_time' },
  { label: 'Classes', value: 'fitness_class' },
  { label: 'Doctor', value: 'doctor_appt' },
  { label: 'Tickets', value: 'tickets' },
] as const;

type BookingCategory = (typeof CATEGORIES)[number]['value'];

const CATEGORY_PROVIDERS: Record<BookingCategory, readonly string[]> = {
  reservation: ['OpenTable', 'Resy', 'Yelp'],
  tee_time: ['TeeOff', 'Supreme Golf', 'Lightspeed Golf', 'ForeTees', 'TeeWire'],
  fitness_class: ['Mindbody', 'Classfit', 'Picktime', 'Setmore', 'Simplybook.me'],
  doctor_appt: ['Zocdoc', 'Teladoc Health', 'MinuteClinic Virtual Care', 'Doctor on Demand'],
  tickets: ['TicketSource', 'Square ticketing and events directory'],
};

interface ProviderSetupProgress {
  signupPromptSeen: boolean;
  readyCategories: BookingCategory[];
  firstBookingPromptedCategories: BookingCategory[];
}

const EMPTY_PROVIDER_SETUP_PROGRESS: ProviderSetupProgress = {
  signupPromptSeen: false,
  readyCategories: [],
  firstBookingPromptedCategories: [],
};

function isBookingCategory(value: unknown): value is BookingCategory {
  return CATEGORIES.some((category) => category.value === value);
}

function parseProviderSetupProgress(raw: string | null): ProviderSetupProgress {
  if (!raw) return EMPTY_PROVIDER_SETUP_PROGRESS;
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Saved provider setup preferences have an invalid format.');
  }
  const record = parsed as Record<string, unknown>;
  const readCategories = (value: unknown): BookingCategory[] => {
    if (!Array.isArray(value) || !value.every(isBookingCategory)) {
      throw new Error('Saved provider setup categories have an invalid format.');
    }
    return value;
  };
  if (typeof record.signupPromptSeen !== 'boolean') {
    throw new Error('Saved provider setup preferences have an invalid format.');
  }
  return {
    signupPromptSeen: record.signupPromptSeen,
    readyCategories: readCategories(record.readyCategories),
    firstBookingPromptedCategories: readCategories(record.firstBookingPromptedCategories),
  };
}

async function apiFetch(path: string, options: RequestInit = {}) {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw new Error(error.message);
  const accessToken = data.session?.access_token;
  if (!accessToken) throw new Error('Your session has expired. Sign in again to continue.');
  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
      'Bypass-Tunnel-Reminder': 'true',
      ...(options.headers || {}),
    },
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(errText || `HTTP ${res.status}`);
  }
  return res;
}

async function registerForPushNotificationsAsync(): Promise<string> {
  if (Platform.OS === 'web') return '';
  const { status: existingStatus } = await Notifications.getPermissionsAsync();
  let finalStatus = existingStatus;
  if (existingStatus !== 'granted') {
    const { status } = await Notifications.requestPermissionsAsync();
    finalStatus = status;
  }
  if (finalStatus !== 'granted') return '';
  try {
    const projectId = process.env.EXPO_PUBLIC_EAS_PROJECT_ID;
    const tokenData = await Notifications.getExpoPushTokenAsync(
      projectId ? { projectId } : undefined
    );
    return tokenData.data;
  } catch (e) {
    console.log("Push token skipped (no EAS projectId configured):", e);
    return "";
  }
}

export function CreateBookingForm({
  expoPushToken,
  onCreated,
  userId,
}: {
  expoPushToken: string;
  onCreated: () => void;
  userId: string;
}) {
  const [channel, setChannel] = useState<'voice' | 'web'>('voice');
  const [bookingType, setBookingType] = useState<BookingCategory>('reservation');
  const [venueName, setVenueName] = useState('');
  const [venuePhone, setVenuePhone] = useState('');
  const [venuePhoneSource, setVenuePhoneSource] = useState<'google' | 'manual' | null>(null);
  const [targetUrl, setTargetUrl] = useState('');
  const [portalUsername, setPortalUsername] = useState('');
  const [portalPassword, setPortalPassword] = useState('');
  const [targetDate, setTargetDate] = useState('');
  const [preferredTime, setPreferredTime] = useState('');
  const [fallbackRadius, setFallbackRadius] = useState(60);
  const [partySize, setPartySize] = useState(2);
  const [triggerMode, setTriggerMode] = useState<'now' | 'scheduled'>('now');
  const [triggerAt, setTriggerAt] = useState<Date | null>(null);
  const [extraDetails, setExtraDetails] = useState('');
  const [userName, setUserName] = useState('');
  const [userPhone, setUserPhone] = useState('');
  const [userEmail, setUserEmail] = useState('');
  const [contactInfoLoaded, setContactInfoLoaded] = useState(false);
  const [contactStorageAvailable, setContactStorageAvailable] = useState(true);
  const [contactCollapsed, setContactCollapsed] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [venueLookupStatus, setVenueLookupStatus] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  const [venueMatches, setVenueMatches] = useState<VenueMatch[]>([]);
  const [datePickerFor, setDatePickerFor] = useState<'booking' | 'trigger' | null>(null);
  const [pickerDate, setPickerDate] = useState(new Date());
  const [pickerMonth, setPickerMonth] = useState(new Date());
  const [pickerTime, setPickerTime] = useState('');
  const [providerSetupProgress, setProviderSetupProgress] = useState(EMPTY_PROVIDER_SETUP_PROGRESS);
  const [providerSetupLoaded, setProviderSetupLoaded] = useState(false);
  const [providerSetupMode, setProviderSetupMode] = useState<'signup' | 'first-booking' | null>(null);
  const [providerSetupCategory, setProviderSetupCategory] = useState<BookingCategory | null>(null);
  const [selectedSetupCategories, setSelectedSetupCategories] = useState<BookingCategory[]>([]);
  const contactStorageKey = `${CONTACT_STORAGE_KEY_PREFIX}.${userId}`;
  const providerSetupStorageKey = `${PROVIDER_SETUP_STORAGE_KEY_PREFIX}.${userId}`;
  const latestVenueName = useRef('');
  const latestChannel = useRef(channel);
  const lastLookupQuery = useRef('');
  const contactSaveErrorShown = useRef(false);

  useEffect(() => {
    latestVenueName.current = venueName;
    latestChannel.current = channel;
  }, [venueName, channel]);

  useEffect(() => {
    let active = true;
    AsyncStorage.getItem(contactStorageKey)
      .then((stored) => {
        if (!active) return;
        if (stored) {
          const contact = JSON.parse(stored) as { name?: string; phone?: string; email?: string };
          setUserName(contact.name || '');
          setUserPhone(contact.phone || '');
          setUserEmail(contact.email || '');
          if (contact.name?.trim() && contact.phone?.trim() && contact.email?.trim()) {
            setContactCollapsed(true);
          }
        }
        setContactInfoLoaded(true);
      })
      .catch(() => {
        if (!active) return;
        setContactStorageAvailable(false);
        setContactInfoLoaded(true);
        Alert.alert('Contact Info Unavailable', 'Saved contact details could not be loaded from this device.');
      });
    return () => {
      active = false;
    };
  }, [contactStorageKey]);

  useEffect(() => {
    let active = true;
    const showSetupAfterLoadFailure = (message: string) => {
      setProviderSetupProgress(EMPTY_PROVIDER_SETUP_PROGRESS);
      setSelectedSetupCategories([]);
      setProviderSetupLoaded(true);
      setProviderSetupMode('signup');
      Alert.alert('Provider Setup Unavailable', message);
    };
    AsyncStorage.getItem(providerSetupStorageKey)
      .then((stored) => {
        if (!active) return;
        try {
          const progress = parseProviderSetupProgress(stored);
          setProviderSetupProgress(progress);
          setSelectedSetupCategories(progress.readyCategories);
          setProviderSetupLoaded(true);
          if (!progress.signupPromptSeen) setProviderSetupMode('signup');
        } catch (error) {
          showSetupAfterLoadFailure(
            error instanceof Error ? error.message : 'Saved provider setup preferences could not be read.'
          );
        }
      })
      .catch((error: unknown) => {
        if (!active) return;
        showSetupAfterLoadFailure(
          error instanceof Error ? error.message : 'Provider setup preferences could not be loaded.'
        );
      });
    return () => {
      active = false;
    };
  }, [providerSetupStorageKey]);

  const saveProviderSetupProgress = async (progress: ProviderSetupProgress): Promise<boolean> => {
    try {
      await AsyncStorage.setItem(providerSetupStorageKey, JSON.stringify(progress));
      setProviderSetupProgress(progress);
      return true;
    } catch (error) {
      Alert.alert(
        'Provider Setup Not Saved',
        error instanceof Error ? error.message : 'Provider setup preferences could not be saved.'
      );
      return false;
    }
  };

  const finishSignupProviderSetup = async (saveSelectedCategories: boolean) => {
    const progress = {
      ...providerSetupProgress,
      signupPromptSeen: true,
      readyCategories: saveSelectedCategories
        ? selectedSetupCategories
        : providerSetupProgress.readyCategories,
    };
    await saveProviderSetupProgress(progress);
    setProviderSetupMode(null);
  };

  const finishFirstBookingProviderSetup = async (
    markReady: boolean,
    continueToReview: boolean
  ) => {
    if (!providerSetupCategory) {
      setProviderSetupMode(null);
      return;
    }
    const category = providerSetupCategory;
    const progress: ProviderSetupProgress = {
      ...providerSetupProgress,
      readyCategories: markReady
        ? [...new Set([...providerSetupProgress.readyCategories, category])]
        : providerSetupProgress.readyCategories,
      firstBookingPromptedCategories: [
        ...new Set([...providerSetupProgress.firstBookingPromptedCategories, category]),
      ],
    };
    await saveProviderSetupProgress(progress);
    setProviderSetupMode(null);
    setProviderSetupCategory(null);
    if (continueToReview) setReviewing(true);
  };

  useEffect(() => {
    if (!contactInfoLoaded || !contactStorageAvailable) return;
    const timer = setTimeout(() => {
      AsyncStorage.setItem(
        contactStorageKey,
        JSON.stringify({ name: userName, phone: userPhone, email: userEmail })
      ).catch(() => {
        if (!contactSaveErrorShown.current) {
          contactSaveErrorShown.current = true;
          Alert.alert('Contact Info Not Saved', 'Your contact details could not be saved on this device.');
        }
      });
    }, 400);
    return () => clearTimeout(timer);
  }, [contactInfoLoaded, contactStorageAvailable, userName, userPhone, userEmail, contactStorageKey]);

  const runVenueLookup = useCallback(async (rawQuery: string) => {
    const query = rawQuery.trim();
    if (query.length < 3 || latestChannel.current !== 'voice') return;
    if (lastLookupQuery.current === query) return;
    lastLookupQuery.current = query;
    setVenueLookupStatus('loading');
    const isStale = () =>
      latestVenueName.current.trim() !== query || latestChannel.current !== 'voice';
    try {
      const res = await apiFetch('/lookup-venue', {
        method: 'POST',
        body: JSON.stringify({ query, regionCode: 'US' }),
      });
      const data = await res.json();
      if (isStale()) return;
      const results: VenueMatch[] = Array.isArray(data?.results) ? data.results : [];
      setVenueMatches(results);
      setVenueLookupStatus('done');
      const top = results[0];
      if (top?.phoneNumber && !venuePhone.trim()) {
        setVenuePhone(top.phoneNumber);
        setVenuePhoneSource('google');
      }
    } catch {
      if (isStale()) return;
      lastLookupQuery.current = '';
      setVenueMatches([]);
      setVenueLookupStatus('error');
    }
  }, [venuePhone]);

  // Debounced lookup while typing the venue name.
  useEffect(() => {
    if (channel !== 'voice' || venueName.trim().length < 3) {
      lastLookupQuery.current = '';
      return;
    }
    const timer = setTimeout(() => {
      runVenueLookup(venueName);
    }, 800);
    return () => clearTimeout(timer);
  }, [venueName, channel, runVenueLookup]);

  const applyVenueMatch = (match: VenueMatch) => {
    lastLookupQuery.current = (match.businessName || '').trim();
    setVenueName(match.businessName);
    if (match.phoneNumber) {
      setVenuePhone(match.phoneNumber);
      setVenuePhoneSource('google');
    }
    setVenueMatches([]);
    setVenueLookupStatus('done');
  };

  const openDatePicker = (picker: 'booking' | 'trigger') => {
    const selected = picker === 'booking'
      ? dateFromKey(targetDate) || new Date()
      : triggerAt || new Date();
    setPickerDate(selected);
    setPickerMonth(new Date(selected.getFullYear(), selected.getMonth(), 1));
    setPickerTime(picker === 'trigger' && triggerAt
      ? minutesToTime(triggerAt.getHours() * 60 + triggerAt.getMinutes())
      : '');
    setDatePickerFor(picker);
  };

  const savePickedDate = () => {
    if (datePickerFor === 'booking') {
      setTargetDate(dateToKey(pickerDate));
      setDatePickerFor(null);
      return;
    }
    if (datePickerFor !== 'trigger') return;
    const minutes = timeToMinutes(pickerTime);
    if (minutes === null) return;
    const scheduled = new Date(pickerDate);
    scheduled.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
    setTriggerAt(scheduled);
    setDatePickerFor(null);
  };

  const handleReview = () => {
    if (!venueName.trim() || !userName.trim() || !userPhone.trim() || !userEmail.trim()) {
      Alert.alert('Missing Info', 'Please enter your contact details and venue name.');
      return;
    }
    if (channel === 'voice' && !venuePhone.trim()) {
      Alert.alert('Missing Phone', 'Please enter the venue phone number for a voice call.');
      return;
    }
    if (channel === 'web' && !targetUrl.trim()) {
      Alert.alert('Missing URL', 'Please enter the booking URL (Resy, OpenTable, Tock, Mindbody, ForeUP).');
      return;
    }
    if (!targetDate || !preferredTime) {
      Alert.alert('Missing Date or Time', 'Choose a booking date and preferred time before continuing.');
      return;
    }
    if (triggerMode === 'scheduled' && !triggerAt) {
      Alert.alert('Missing Schedule Time', 'Choose when the concierge request should start.');
      return;
    }
    if (triggerMode === 'scheduled' && triggerAt && triggerAt <= new Date()) {
      Alert.alert('Invalid Schedule Time', 'Choose a future date and time, or run the request now.');
      return;
    }
    if (!providerSetupLoaded) {
      Alert.alert('Provider Setup Loading', 'Please wait for provider setup preferences to load.');
      return;
    }
    if (
      !providerSetupProgress.readyCategories.includes(bookingType) &&
      !providerSetupProgress.firstBookingPromptedCategories.includes(bookingType)
    ) {
      setProviderSetupCategory(bookingType);
      setProviderSetupMode('first-booking');
      return;
    }
    setReviewing(true);
  };

  const handleSubmit = async () => {
    setSubmitting(true);
    try {
      await apiFetch('/bookings', {
        method: 'POST',
        body: JSON.stringify({
          user_name: userName,
          user_phone: userPhone,
          user_email: userEmail,
          expo_push_token: expoPushToken,
          booking_type: bookingType,
          channel,
          venue_name: venueName,
          venue_phone: venuePhone,
          target_url: targetUrl,
          portal_username: portalUsername,
          portal_password: portalPassword,
          target_date: targetDate,
          preferred_time: preferredTime,
          fallback_window: getFallbackWindow(preferredTime, fallbackRadius),
          party_size: partySize,
          extra_details: extraDetails,
          trigger_at: triggerMode === 'scheduled' && triggerAt ? triggerAt.toISOString() : null,
        }),
      });
      Alert.alert('Queued', `Concierge ${channel} booking scheduled for ${venueName}.`);
      setVenueName('');
      setVenuePhone('');
      setVenuePhoneSource(null);
      setExtraDetails('');
      onCreated();
    } catch (err: any) {
      Alert.alert('Booking Error', err.message || 'Failed to schedule booking.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ScrollView style={styles.formContainer} contentContainerStyle={{ paddingBottom: 40 }}>
      {!reviewing ? (
        <>
          <Text style={styles.sectionTitle}>How should we make the booking?</Text>
          <View style={styles.segmentedRow}>
            {(['voice', 'web'] as const).map((ch) => (
              <TouchableOpacity
                key={ch}
                style={[styles.segmentBtn, channel === ch && styles.segmentBtnActive]}
                onPress={() => {
                  setChannel(ch);
                  if (ch !== 'voice') {
                    setVenueMatches([]);
                    setVenueLookupStatus('idle');
                    lastLookupQuery.current = '';
                  }
                }}
              >
                <Text style={[styles.segmentText, channel === ch && styles.segmentTextActive]}>
                  {ch === 'voice' ? 'Voice call' : 'Website'}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <Text style={styles.sectionTitle}>Booking type</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 12 }}>
            {CATEGORIES.map((cat) => (
              <TouchableOpacity
                key={cat.value}
                style={[styles.chip, bookingType === cat.value && styles.chipActive]}
                onPress={() => setBookingType(cat.value)}
              >
                <Text style={[styles.chipText, bookingType === cat.value && styles.chipTextActive]}>
                  {cat.label}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>

          <Text style={styles.sectionTitle}>Where?</Text>
          <TextInput
            style={styles.input}
            placeholder={channel === 'voice' ? 'Venue, course, or clinic' : 'Business or venue name'}
            value={venueName}
            onChangeText={(value) => {
              setVenueName(value);
              setVenuePhoneSource(null);
              setVenueMatches([]);
              setVenueLookupStatus(value.trim().length < 3 ? 'idle' : 'loading');
              if (value.trim().length < 3) lastLookupQuery.current = '';
            }}
            onBlur={() => runVenueLookup(venueName)}
          />
          {channel === 'voice' && venueLookupStatus === 'loading' ? (
            <Text style={styles.suggestHint}>Looking up venues…</Text>
          ) : null}
          {channel === 'voice' && venueLookupStatus === 'error' ? (
            <Text style={styles.suggestHint}>Couldn’t load suggestions. Enter the phone number below.</Text>
          ) : null}
          {channel === 'voice' ? (
            <>
              <TextInput
                style={styles.input}
                placeholder="Venue phone"
                keyboardType="phone-pad"
                value={venuePhone}
                onChangeText={(value) => {
                  setVenuePhone(value);
                  setVenuePhoneSource(value.trim() ? 'manual' : null);
                }}
              />
              {venuePhoneSource === 'google' ? (
                <Text style={styles.fieldHint}>From Google · tap the phone field to change</Text>
              ) : null}
            </>
          ) : (
            <TextInput
              style={styles.input}
              placeholder="Booking website URL"
              autoCapitalize="none"
              keyboardType="url"
              value={targetUrl}
              onChangeText={setTargetUrl}
            />
          )}

          <Text style={styles.sectionTitle}>When?</Text>
          <TouchableOpacity style={styles.pickerButton} onPress={() => openDatePicker('booking')}>
            <Text style={targetDate ? styles.pickerButtonText : styles.pickerPlaceholder}>
              {targetDate
                ? (dateFromKey(targetDate)?.toLocaleDateString(undefined, {
                    weekday: 'short',
                    month: 'long',
                    day: 'numeric',
                    year: 'numeric',
                  }) || targetDate)
                : 'Choose a date'}
            </Text>
          </TouchableOpacity>
          <Text style={styles.fieldLabel}>Preferred time</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.optionScroller}>
            {TIME_OPTIONS.map((time) => (
              <TouchableOpacity
                key={time}
                style={[styles.chip, preferredTime === time && styles.chipActive]}
                onPress={() => setPreferredTime(time)}
              >
                <Text style={[styles.chipText, preferredTime === time && styles.chipTextActive]}>{time}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
          <Text style={styles.fieldLabel}>If that time isn’t available, try within</Text>
          <View style={styles.segmentedRow}>
            {[30, 60, 90].map((minutes) => (
              <TouchableOpacity
                key={minutes}
                style={[styles.segmentBtn, fallbackRadius === minutes && styles.segmentBtnActive]}
                onPress={() => setFallbackRadius(minutes)}
              >
                <Text style={[styles.segmentText, fallbackRadius === minutes && styles.segmentTextActive]}>
                  {minutes === 60 ? '1 hour' : `${minutes} min`}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
          <View style={styles.stepperRow}>
            <Text style={styles.fieldLabel}>Party size</Text>
            <View style={styles.stepper}>
              <TouchableOpacity
                accessibilityLabel="Decrease party size"
                style={styles.stepperButton}
                onPress={() => setPartySize((size) => Math.max(1, size - 1))}
              >
                <Text style={styles.stepperButtonText}>−</Text>
              </TouchableOpacity>
              <Text style={styles.stepperValue}>{partySize}</Text>
              <TouchableOpacity
                accessibilityLabel="Increase party size"
                style={styles.stepperButton}
                onPress={() => setPartySize((size) => Math.min(20, size + 1))}
              >
                <Text style={styles.stepperButtonText}>+</Text>
              </TouchableOpacity>
            </View>
          </View>

          <TouchableOpacity
            style={styles.advancedToggle}
            onPress={() => setShowAdvanced((expanded) => !expanded)}
          >
            <Text style={styles.advancedToggleText}>{showAdvanced ? 'Hide' : 'Show'} advanced options</Text>
          </TouchableOpacity>
          {showAdvanced ? (
            <View>
              <Text style={styles.sectionTitle}>Start</Text>
              <View style={styles.segmentedRow}>
                {(['now', 'scheduled'] as const).map((mode) => (
                  <TouchableOpacity
                    key={mode}
                    style={[styles.segmentBtn, triggerMode === mode && styles.segmentBtnActive]}
                    onPress={() => setTriggerMode(mode)}
                  >
                    <Text style={[styles.segmentText, triggerMode === mode && styles.segmentTextActive]}>
                      {mode === 'now' ? 'Run now' : 'Schedule for…'}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              {triggerMode === 'scheduled' ? (
                <TouchableOpacity style={styles.pickerButton} onPress={() => openDatePicker('trigger')}>
                  <Text style={triggerAt ? styles.pickerButtonText : styles.pickerPlaceholder}>
                    {triggerAt
                      ? triggerAt.toLocaleString(undefined, {
                          month: 'short',
                          day: 'numeric',
                          year: 'numeric',
                          hour: 'numeric',
                          minute: '2-digit',
                        })
                      : 'Choose date and time'}
                  </Text>
                </TouchableOpacity>
              ) : null}
              {channel === 'web' ? (
                <>
                  <Text style={styles.sectionTitle}>Website login (optional)</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="Portal username or email"
                    autoCapitalize="none"
                    value={portalUsername}
                    onChangeText={setPortalUsername}
                  />
                  <TextInput
                    style={styles.input}
                    placeholder="Portal password"
                    secureTextEntry
                    value={portalPassword}
                    onChangeText={setPortalPassword}
                  />
                </>
              ) : null}
              <Text style={styles.sectionTitle}>Extra details</Text>
              <TextInput
                style={[styles.input, styles.multilineInput]}
                placeholder="Preferences, accessibility needs, or other notes"
                multiline
                value={extraDetails}
                onChangeText={setExtraDetails}
              />
            </View>
          ) : null}

          <View style={styles.contactSection}>
            <View style={styles.contactHeader}>
              <Text style={styles.sectionTitle}>Your contact info</Text>
              {contactCollapsed ? (
                <TouchableOpacity onPress={() => setContactCollapsed(false)}>
                  <Text style={styles.advancedToggleText}>Edit</Text>
                </TouchableOpacity>
              ) : null}
            </View>
            {contactCollapsed ? (
              <Text style={styles.contactSummary}>{userName} · {userPhone} · {userEmail}</Text>
            ) : (
              <>
                <TextInput
                  style={styles.input}
                  placeholder="Full name"
                  value={userName}
                  onChangeText={(value) => {
                    setUserName(value);
                    if (value.trim() && userPhone.trim() && userEmail.trim()) setContactCollapsed(true);
                  }}
                />
                <TextInput
                  style={styles.input}
                  placeholder="Callback phone"
                  keyboardType="phone-pad"
                  value={userPhone}
                  onChangeText={(value) => {
                    setUserPhone(value);
                    if (userName.trim() && value.trim() && userEmail.trim()) setContactCollapsed(true);
                  }}
                />
                <TextInput
                  style={styles.input}
                  placeholder="Email address"
                  keyboardType="email-address"
                  autoCapitalize="none"
                  value={userEmail}
                  onChangeText={(value) => {
                    setUserEmail(value);
                    if (userName.trim() && userPhone.trim() && value.trim()) setContactCollapsed(true);
                  }}
                />
              </>
            )}
          </View>

          <TouchableOpacity style={styles.primaryBtn} onPress={handleReview}>
            <Text style={styles.primaryBtnText}>Review request</Text>
          </TouchableOpacity>
        </>
      ) : (
        <View style={styles.reviewCard}>
          <Text style={styles.reviewTitle}>Review your request</Text>
          <Text style={styles.reviewVenue}>{venueName}</Text>
          <Text style={styles.reviewText}>{channel === 'voice' ? venuePhone : targetUrl}</Text>
          <Text style={styles.reviewText}>
            {dateFromKey(targetDate)?.toLocaleDateString(undefined, {
              weekday: 'long',
              month: 'long',
              day: 'numeric',
              year: 'numeric',
            }) || targetDate}
          </Text>
          <Text style={styles.reviewText}>
            {preferredTime} · flexible by {fallbackRadius === 60 ? '1 hour' : `${fallbackRadius} minutes`}
          </Text>
          <Text style={styles.reviewText}>Party of {partySize} · {bookingType.replace('_', ' ')}</Text>
          <Text style={styles.reviewText}>
            {triggerMode === 'now' || !triggerAt
              ? 'Starts now'
              : `Starts ${triggerAt.toLocaleString(undefined, {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                  hour: 'numeric',
                  minute: '2-digit',
                })}`}
          </Text>
          <View style={styles.reviewActions}>
            <TouchableOpacity style={styles.actionBtnSecondary} onPress={() => setReviewing(false)} disabled={submitting}>
              <Text style={styles.actionBtnSecondaryText}>Edit</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.primaryBtn} onPress={handleSubmit} disabled={submitting}>
              {submitting ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={styles.primaryBtnText}>Confirm and dispatch</Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      )}

      <Modal
        visible={venueMatches.length > 0}
        transparent
        animationType="fade"
        onRequestClose={() => setVenueMatches([])}
      >
        <View style={styles.suggestModalOverlay}>
          <View style={styles.suggestSheet}>
            <View style={styles.suggestHeader}>
              <Text style={styles.suggestTitle}>Choose a venue</Text>
              <TouchableOpacity onPress={() => setVenueMatches([])}>
                <Text style={styles.advancedToggleText}>Close</Text>
              </TouchableOpacity>
            </View>
            <FlatList
              data={venueMatches}
              keyExtractor={(match, index) => `${match.businessName}-${match.formattedAddress}-${index}`}
              keyboardShouldPersistTaps="handled"
              renderItem={({ item }) => (
                <TouchableOpacity style={styles.suggestItem} onPress={() => applyVenueMatch(item)}>
                  <Text style={styles.suggestName}>{item.businessName}</Text>
                  {item.formattedAddress ? (
                    <Text style={styles.suggestAddr}>{item.formattedAddress}</Text>
                  ) : null}
                  {item.phoneNumber ? (
                    <Text style={styles.suggestPhone}>{item.phoneNumber}</Text>
                  ) : (
                    <Text style={styles.suggestAddr}>No phone listed</Text>
                  )}
                </TouchableOpacity>
              )}
            />
          </View>
        </View>
      </Modal>

      <Modal
        visible={datePickerFor !== null}
        transparent
        animationType="slide"
        onRequestClose={() => setDatePickerFor(null)}
      >
        <View style={styles.pickerModalOverlay}>
          <View style={styles.calendarSheet}>
            <View style={styles.calendarHeader}>
              <TouchableOpacity
                accessibilityLabel="Previous month"
                onPress={() => setPickerMonth((month) => new Date(month.getFullYear(), month.getMonth() - 1, 1))}
              >
                <Text style={styles.calendarNav}>‹</Text>
              </TouchableOpacity>
              <Text style={styles.calendarMonth}>
                {pickerMonth.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
              </Text>
              <TouchableOpacity
                accessibilityLabel="Next month"
                onPress={() => setPickerMonth((month) => new Date(month.getFullYear(), month.getMonth() + 1, 1))}
              >
                <Text style={styles.calendarNav}>›</Text>
              </TouchableOpacity>
            </View>
            <View style={styles.calendarGrid}>
              {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((day, index) => (
                <Text key={`${day}-${index}`} style={styles.calendarWeekday}>{day}</Text>
              ))}
              {Array.from({ length: 42 }, (_, index) => {
                const day = index - new Date(pickerMonth.getFullYear(), pickerMonth.getMonth(), 1).getDay() + 1;
                const daysInMonth = new Date(pickerMonth.getFullYear(), pickerMonth.getMonth() + 1, 0).getDate();
                if (day < 1 || day > daysInMonth) {
                  return <View key={`empty-${index}`} style={styles.calendarDay} />;
                }
                const date = new Date(pickerMonth.getFullYear(), pickerMonth.getMonth(), day);
                const selected = dateToKey(date) === dateToKey(pickerDate);
                const disabled = dateToKey(date) < dateToKey(new Date());
                return (
                  <TouchableOpacity
                    key={dateToKey(date)}
                    disabled={disabled}
                    style={[styles.calendarDay, selected && styles.calendarDaySelected, disabled && styles.calendarDayDisabled]}
                    onPress={() => setPickerDate(date)}
                  >
                    <Text style={[
                      styles.calendarDayText,
                      selected && styles.calendarDayTextSelected,
                      disabled && styles.calendarDayTextDisabled,
                    ]}>{day}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            {datePickerFor === 'trigger' ? (
              <>
                <Text style={styles.fieldLabel}>Start time</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.optionScroller}>
                  {TIME_OPTIONS.map((time) => (
                    <TouchableOpacity
                      key={time}
                      style={[styles.chip, pickerTime === time && styles.chipActive]}
                      onPress={() => setPickerTime(time)}
                    >
                      <Text style={[styles.chipText, pickerTime === time && styles.chipTextActive]}>{time}</Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              </>
            ) : null}
            <View style={styles.reviewActions}>
              <TouchableOpacity style={styles.actionBtnSecondary} onPress={() => setDatePickerFor(null)}>
                <Text style={styles.actionBtnSecondaryText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.primaryBtn, datePickerFor === 'trigger' && !pickerTime && styles.disabledButton]}
                onPress={savePickedDate}
                disabled={datePickerFor === 'trigger' && !pickerTime}
              >
                <Text style={styles.primaryBtnText}>Use this {datePickerFor === 'trigger' ? 'date and time' : 'date'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        visible={providerSetupMode !== null}
        transparent
        animationType="slide"
        onRequestClose={() => {
          if (providerSetupMode === 'signup') {
            void finishSignupProviderSetup(false);
          } else if (providerSetupMode === 'first-booking') {
            void finishFirstBookingProviderSetup(false, false);
          }
        }}
      >
        <View style={styles.setupModalOverlay}>
          <View style={styles.setupSheet}>
            <Text style={styles.setupTitle}>
              {providerSetupMode === 'signup' ? 'Set up provider accounts' : 'Prepare this provider account'}
            </Text>
            <Text style={styles.setupDescription}>
              Create or sign in to these providers directly, keep each login in the provider account or your
              password manager, and add payment details with the provider when supported. This checklist
              does not collect provider passwords or card details. Never enter a card number or CVC in Concierge.
            </Text>
            <ScrollView style={styles.setupCategoryList}>
              {CATEGORIES
                .filter((category) => (
                  providerSetupMode === 'signup' || category.value === providerSetupCategory
                ))
                .map((category) => {
                  const isReady = providerSetupMode === 'signup'
                    ? selectedSetupCategories.includes(category.value)
                    : providerSetupProgress.readyCategories.includes(category.value);
                  return (
                    <TouchableOpacity
                      key={category.value}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: isReady }}
                      style={styles.setupCategoryCard}
                      onPress={() => {
                        if (providerSetupMode === 'signup') {
                          setSelectedSetupCategories((selected) => (
                            selected.includes(category.value)
                              ? selected.filter((value) => value !== category.value)
                              : [...selected, category.value]
                          ));
                        }
                      }}
                      disabled={providerSetupMode !== 'signup'}
                    >
                      <Text style={styles.setupCategoryTitle}>
                        {isReady ? '✓ ' : ''}{category.label}
                      </Text>
                      <Text style={styles.setupProviderNames}>
                        {CATEGORY_PROVIDERS[category.value].join(' · ')}
                      </Text>
                      {providerSetupMode === 'signup' ? (
                        <Text style={styles.setupReadyHint}>
                          {isReady ? 'Account setup marked complete' : 'Tap when you have set these up'}
                        </Text>
                      ) : null}
                    </TouchableOpacity>
                  );
                })}
            </ScrollView>
            <View style={styles.setupActions}>
              {providerSetupMode === 'signup' ? (
                <>
                  <TouchableOpacity
                    style={styles.actionBtnSecondary}
                    onPress={() => { void finishSignupProviderSetup(false); }}
                  >
                    <Text style={styles.actionBtnSecondaryText}>Set up later</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.primaryBtn}
                    onPress={() => { void finishSignupProviderSetup(true); }}
                  >
                    <Text style={styles.primaryBtnText}>Continue</Text>
                  </TouchableOpacity>
                </>
              ) : (
                <>
                  <TouchableOpacity
                    style={styles.actionBtnSecondary}
                    onPress={() => { void finishFirstBookingProviderSetup(false, true); }}
                  >
                    <Text style={styles.actionBtnSecondaryText}>Continue without setup</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.primaryBtn}
                    onPress={() => { void finishFirstBookingProviderSetup(true, true); }}
                  >
                    <Text style={styles.primaryBtnText}>Account set up</Text>
                  </TouchableOpacity>
                </>
              )}
            </View>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}

export function BookingsDashboard({ refreshSignal }: { refreshSignal: number }) {
  const [bookings, setBookings] = useState<BookingRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [expandedTranscriptId, setExpandedTranscriptId] = useState<string | null>(null);
  const requestInFlight = useRef(false);

  const loadBookings = useCallback(async (quiet = false) => {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    try {
      const res = await apiFetch('/bookings');
      const data = await res.json();
      setBookings(data);
      setLoadError('');
    } catch (err: any) {
      const message = err.message || 'Unable to fetch bookings.';
      setLoadError(message);
      if (!quiet) Alert.alert('Load Error', message);
    } finally {
      requestInFlight.current = false;
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => loadBookings(), 0);
    return () => clearTimeout(timer);
  }, [loadBookings, refreshSignal]);

  const hasActiveBookings = bookings.some((booking) =>
    ['scheduled', 'calling', 'retrying'].includes(booking.status.toLowerCase())
  );

  useEffect(() => {
    if (!hasActiveBookings) return;
    const interval = setInterval(() => loadBookings(true), 15000);
    return () => clearInterval(interval);
  }, [hasActiveBookings, loadBookings]);

  const handleCancel = async (id: string) => {
    try {
      await apiFetch(`/bookings/${id}/cancel`, { method: 'POST' });
      loadBookings();
    } catch (err: any) {
      Alert.alert('Cancel Failed', err.message);
    }
  };

  const handleRetry = async (id: string) => {
    try {
      await apiFetch(`/bookings/${id}/retry`, { method: 'POST' });
      Alert.alert('Retrying', 'Concierge re-dispatched.');
      loadBookings();
    } catch (err: any) {
      Alert.alert('Retry Failed', err.message);
    }
  };

  const handleDownloadIcs = async (booking: BookingRecord) => {
    try {
      const fileUri = `${FileSystem.cacheDirectory}booking-${booking.id.slice(0, 8)}.ics`;
      if (booking.ics_base64) {
        await FileSystem.writeAsStringAsync(fileUri, booking.ics_base64, {
          encoding: FileSystem.EncodingType.Base64,
        });
      } else {
        const res = await apiFetch(`/bookings/${booking.id}/calendar.ics`);
        const icsText = await res.text();
        await FileSystem.writeAsStringAsync(fileUri, icsText, {
          encoding: FileSystem.EncodingType.UTF8,
        });
      }
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(fileUri, { mimeType: 'text/calendar' });
      } else {
        Alert.alert('Saved', `Calendar invite written to ${fileUri}`);
      }
    } catch (err: any) {
      Alert.alert('Calendar Error', err.message || 'Could not export .ics file.');
    }
  };

  const handleCheckWithVenue = async (booking: BookingRecord) => {
    const phoneNumber = booking.venue_phone?.replace(/[^\d+*#]/g, '');
    if (!phoneNumber) {
      Alert.alert('Phone Unavailable', 'This booking does not have a venue phone number.');
      return;
    }
    try {
      await Linking.openURL(`tel:${phoneNumber}`);
    } catch (err: any) {
      Alert.alert('Unable to Call', err.message || 'Could not open the phone app.');
    }
  };

  if (loading) {
    return <ActivityIndicator style={{ marginTop: 40 }} size="large" color="#111827" />;
  }

  return (
    <FlatList
      data={bookings}
      keyExtractor={(item) => item.id}
      contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true);
            loadBookings();
          }}
        />
      }
      ListEmptyComponent={<Text style={styles.emptyText}>No bookings yet. Tap &quot;New Request&quot; to start.</Text>}
      ListHeaderComponent={loadError ? <Text style={styles.loadError}>{loadError}</Text> : undefined}
      renderItem={({ item }) => {
        const isConfirmed = item.status === 'confirmed';
        const isCancellable = ['scheduled', 'retrying'].includes(item.status);
        const statusLabel = getStatusLabel(item.status);
        const notesIndicateUnconfirmed = item.notes?.toLowerCase().includes('before a confirmation was logged') || false;
        const needsVenueCheck = item.status === 'completed_unconfirmed' || notesIndicateUnconfirmed;
        const canRetry = !isConfirmed && !isCancellable && !needsVenueCheck && item.status !== 'cancelled';
        return (
          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <Text style={styles.venueTitle}>{item.venue_name}</Text>
              <View style={[
                styles.badge,
                isConfirmed ? styles.badgeSuccess : needsVenueCheck ? styles.badgeWarning : styles.badgeNeutral,
              ]}>
                <Text style={[
                  styles.badgeText,
                  isConfirmed && { color: '#065F46' },
                  needsVenueCheck && { color: '#92400E' },
                ]}>
                  {statusLabel}
                </Text>
              </View>
            </View>

            <Text style={styles.metaText}>
              {item.target_date} • {item.booked_time || item.preferred_time} • Party of {item.party_size} (
              {item.channel})
            </Text>

            {item.confirmation_number ? (
              <Text style={styles.confText}>Confirmation #: {item.confirmation_number}</Text>
            ) : null}

            {item.notes ? <Text style={styles.notesText}>{item.notes}</Text> : null}
            {item.transcript ? (
              <View style={styles.transcriptContainer}>
                <TouchableOpacity
                  onPress={() => setExpandedTranscriptId((id) => id === item.id ? null : item.id)}
                >
                  <Text style={styles.transcriptToggle}>
                    {expandedTranscriptId === item.id ? 'Hide call transcript' : 'View call transcript'}
                  </Text>
                </TouchableOpacity>
                {expandedTranscriptId === item.id ? (
                  <Text selectable style={styles.transcriptText}>{item.transcript}</Text>
                ) : null}
              </View>
            ) : null}

            <View style={styles.actionRow}>
              {needsVenueCheck && (
                <TouchableOpacity style={styles.actionBtnWarning} onPress={() => handleCheckWithVenue(item)}>
                  <Text style={styles.actionBtnWarningText}>Check with venue</Text>
                </TouchableOpacity>
              )}
              {isConfirmed && (
                <TouchableOpacity style={styles.actionBtnPrimary} onPress={() => handleDownloadIcs(item)}>
                  <Text style={styles.actionBtnPrimaryText}>Add to Calendar (.ics)</Text>
                </TouchableOpacity>
              )}
              {isCancellable && (
                <TouchableOpacity style={styles.actionBtnDanger} onPress={() => handleCancel(item.id)}>
                  <Text style={styles.actionBtnDangerText}>Cancel</Text>
                </TouchableOpacity>
              )}
              {canRetry && (
                <TouchableOpacity style={styles.actionBtnSecondary} onPress={() => handleRetry(item.id)}>
                  <Text style={styles.actionBtnSecondaryText}>Retry Now</Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
        );
      }}
    />
  );
}

export default function ConciergeAppScreen() {
  const [session, setSession] = useState<Session | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<'new' | 'list'>('new');
  const [expoPushToken, setExpoPushToken] = useState('');
  const [refreshSignal, setRefreshSignal] = useState(0);

  useEffect(() => {
    let active = true;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
    });
    supabase.auth.getSession()
      .then(({ data, error }) => {
        if (!active) return;
        if (error) Alert.alert('Authentication Error', error.message);
        setSession(data.session);
        setAuthLoading(false);
      })
      .catch((error: unknown) => {
        if (!active) return;
        Alert.alert(
          'Authentication Error',
          error instanceof Error ? error.message : 'Could not restore your sign-in session.'
        );
        setAuthLoading(false);
      });
    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    registerForPushNotificationsAsync().then(setExpoPushToken);
  }, []);

  const handleSignOut = async () => {
    try {
      const { error } = await supabase.auth.signOut();
      if (error) Alert.alert('Sign Out Error', error.message);
    } catch (error) {
      Alert.alert(
        'Sign Out Error',
        error instanceof Error ? error.message : 'Could not sign out.'
      );
    }
  };

  if (authLoading) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <ActivityIndicator style={{ marginTop: 40 }} size="large" color="#111827" />
      </SafeAreaView>
    );
  }
  if (!session) return <AuthScreen />;

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.topBar}>
        <View style={styles.accountRow}>
          <View>
            <Text style={styles.headerTitle}>Concierge AI</Text>
            {session.user.email ? <Text style={styles.accountEmail}>{session.user.email}</Text> : null}
          </View>
          <TouchableOpacity onPress={handleSignOut}>
            <Text style={styles.signOutText}>Sign out</Text>
          </TouchableOpacity>
        </View>
        <View style={styles.tabSwitch}>
          <TouchableOpacity
            style={[styles.tabBtn, activeTab === 'new' && styles.tabBtnActive]}
            onPress={() => setActiveTab('new')}
          >
            <Text style={[styles.tabText, activeTab === 'new' && styles.tabTextActive]}>New Request</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.tabBtn, activeTab === 'list' && styles.tabBtnActive]}
            onPress={() => {
              setRefreshSignal((s) => s + 1);
              setActiveTab('list');
            }}
          >
            <Text style={[styles.tabText, activeTab === 'list' && styles.tabTextActive]}>My Bookings</Text>
          </TouchableOpacity>
        </View>
      </View>

      {activeTab === 'new' ? (
        <CreateBookingForm
          key={session.user.id}
          expoPushToken={expoPushToken}
          userId={session.user.id}
          onCreated={() => {
            setRefreshSignal((s) => s + 1);
            setActiveTab('list');
          }}
        />
      ) : (
        <BookingsDashboard refreshSignal={refreshSignal} />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F9FAFB' },
  topBar: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
  },
  headerTitle: { fontSize: 22, fontWeight: '700', color: '#111827', marginBottom: 10 },
  accountRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  accountEmail: { color: '#6B7280', fontSize: 12, marginTop: -7, marginBottom: 10 },
  signOutText: { color: '#1D4ED8', fontSize: 13, fontWeight: '600', marginBottom: 10 },
  tabSwitch: { flexDirection: 'row', backgroundColor: '#F3F4F6', borderRadius: 8, padding: 3 },
  tabBtn: { flex: 1, paddingVertical: 8, alignItems: 'center', borderRadius: 6 },
  tabBtnActive: { backgroundColor: '#FFFFFF' },
  tabText: { fontSize: 14, fontWeight: '600', color: '#6B7280' },
  tabTextActive: { color: '#111827' },
  formContainer: { padding: 16 },
  sectionTitle: { fontSize: 13, fontWeight: '700', color: '#374151', marginTop: 12, marginBottom: 6 },
  segmentedRow: { flexDirection: 'row', gap: 8, marginBottom: 8 },
  segmentBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#D1D5DB',
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
  },
  segmentBtnActive: { backgroundColor: '#111827', borderColor: '#111827' },
  segmentText: { fontWeight: '600', color: '#374151' },
  segmentTextActive: { color: '#FFFFFF' },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    backgroundColor: '#E5E7EB',
    marginRight: 8,
  },
  chipActive: { backgroundColor: '#111827' },
  chipText: { fontSize: 13, fontWeight: '600', color: '#374151' },
  chipTextActive: { color: '#FFFFFF' },
  suggestHint: { fontSize: 12, color: '#6B7280', marginBottom: 8 },
  fieldHint: { fontSize: 12, color: '#6B7280', marginTop: -4, marginBottom: 10 },
  fieldLabel: { fontSize: 13, fontWeight: '600', color: '#374151', marginBottom: 8 },
  pickerButton: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 13,
    marginBottom: 12,
  },
  pickerButtonText: { fontSize: 15, color: '#111827' },
  pickerPlaceholder: { fontSize: 15, color: '#6B7280' },
  optionScroller: { marginBottom: 8 },
  stepperRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginVertical: 6 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  stepperButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#E5E7EB',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepperButtonText: { fontSize: 22, lineHeight: 25, color: '#111827' },
  stepperValue: { minWidth: 24, textAlign: 'center', fontSize: 16, fontWeight: '700', color: '#111827' },
  advancedToggle: { paddingVertical: 12, borderTopWidth: 1, borderTopColor: '#E5E7EB', marginTop: 12 },
  advancedToggleText: { color: '#1D4ED8', fontSize: 14, fontWeight: '600' },
  multilineInput: { height: 76, textAlignVertical: 'top' },
  contactSection: { borderTopWidth: 1, borderTopColor: '#E5E7EB', marginTop: 10, paddingTop: 4 },
  contactHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  contactSummary: { color: '#4B5563', fontSize: 13, marginBottom: 10 },
  reviewCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 16,
    marginTop: 12,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  reviewTitle: { fontSize: 19, fontWeight: '700', color: '#111827', marginBottom: 14 },
  reviewVenue: { fontSize: 17, fontWeight: '700', color: '#111827', marginBottom: 4 },
  reviewText: { fontSize: 14, color: '#4B5563', marginBottom: 8 },
  reviewActions: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 12 },
  disabledButton: { opacity: 0.5 },
  suggestModalOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(17, 24, 39, 0.45)',
  },
  suggestSheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    paddingHorizontal: 16,
    paddingTop: 18,
    paddingBottom: 28,
    maxHeight: '75%',
  },
  suggestHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  suggestTitle: { fontSize: 16, fontWeight: '700', color: '#111827' },
  suggestItem: { paddingVertical: 12, borderTopWidth: 1, borderTopColor: '#F3F4F6' },
  suggestName: { fontSize: 14, fontWeight: '600', color: '#111827' },
  suggestAddr: { fontSize: 12, color: '#6B7280', marginTop: 2 },
  suggestPhone: { fontSize: 12, color: '#1D4ED8', marginTop: 3 },
  pickerModalOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(17, 24, 39, 0.45)',
  },
  setupModalOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(17, 24, 39, 0.45)',
  },
  setupSheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    paddingHorizontal: 16,
    paddingTop: 20,
    paddingBottom: 28,
    maxHeight: '85%',
  },
  setupTitle: { fontSize: 20, fontWeight: '700', color: '#111827', marginBottom: 8 },
  setupDescription: { color: '#4B5563', fontSize: 13, lineHeight: 19, marginBottom: 12 },
  setupCategoryList: { flexGrow: 0 },
  setupCategoryCard: {
    backgroundColor: '#F9FAFB',
    borderWidth: 1,
    borderColor: '#E5E7EB',
    borderRadius: 10,
    padding: 12,
    marginBottom: 8,
  },
  setupCategoryTitle: { fontSize: 15, fontWeight: '700', color: '#111827' },
  setupProviderNames: { color: '#4B5563', fontSize: 13, lineHeight: 18, marginTop: 4 },
  setupReadyHint: { color: '#1D4ED8', fontSize: 12, marginTop: 6 },
  setupActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 8 },
  calendarSheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 28,
    maxHeight: '90%',
  },
  calendarHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  calendarNav: { fontSize: 30, color: '#111827', paddingHorizontal: 10 },
  calendarMonth: { fontSize: 16, fontWeight: '700', color: '#111827' },
  calendarGrid: { flexDirection: 'row', flexWrap: 'wrap', marginBottom: 12 },
  calendarWeekday: {
    width: '14.2857%',
    textAlign: 'center',
    paddingVertical: 8,
    color: '#6B7280',
    fontSize: 12,
    fontWeight: '600',
  },
  calendarDay: {
    width: '14.2857%',
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 20,
  },
  calendarDaySelected: { backgroundColor: '#111827' },
  calendarDayDisabled: { opacity: 0.45 },
  calendarDayText: { color: '#111827', fontSize: 14 },
  calendarDayTextSelected: { color: '#FFFFFF', fontWeight: '700' },
  calendarDayTextDisabled: { color: '#9CA3AF' },
  input: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    marginBottom: 10,
    color: '#111827',
  },
  primaryBtn: {
    backgroundColor: '#111827',
    paddingVertical: 14,
    borderRadius: 10,
    alignItems: 'center',
    marginTop: 12,
  },
  primaryBtnText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
  loadError: { color: '#991B1B', fontSize: 13, marginBottom: 12 },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 14,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  venueTitle: { fontSize: 16, fontWeight: '700', color: '#111827', flex: 1, marginRight: 8 },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  badgeSuccess: { backgroundColor: '#D1FAE5' },
  badgeWarning: { backgroundColor: '#FEF3C7' },
  badgeNeutral: { backgroundColor: '#F3F4F6' },
  badgeText: { fontSize: 11, fontWeight: '700', color: '#374151' },
  metaText: { fontSize: 13, color: '#4B5563', marginBottom: 4 },
  confText: { fontSize: 13, fontWeight: '700', color: '#065F46', marginBottom: 4 },
  notesText: { fontSize: 13, color: '#6B7280', marginTop: 4 },
  transcriptContainer: { marginTop: 8 },
  transcriptToggle: { color: '#1D4ED8', fontSize: 13, fontWeight: '600' },
  transcriptText: {
    backgroundColor: '#F9FAFB',
    borderRadius: 8,
    color: '#374151',
    fontSize: 12,
    lineHeight: 18,
    marginTop: 8,
    maxHeight: 260,
    padding: 10,
  },
  actionRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
  actionBtnPrimary: { backgroundColor: '#111827', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
  actionBtnPrimaryText: { color: '#FFFFFF', fontSize: 13, fontWeight: '600' },
  actionBtnSecondary: { backgroundColor: '#F3F4F6', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
  actionBtnSecondaryText: { color: '#111827', fontSize: 13, fontWeight: '600' },
  actionBtnDanger: { backgroundColor: '#FEE2E2', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
  actionBtnDangerText: { color: '#991B1B', fontSize: 13, fontWeight: '600' },
  actionBtnWarning: { backgroundColor: '#FEF3C7', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
  actionBtnWarningText: { color: '#92400E', fontSize: 13, fontWeight: '600' },
  emptyText: { textAlign: 'center', color: '#6B7280', marginTop: 40, fontSize: 15 },
});
