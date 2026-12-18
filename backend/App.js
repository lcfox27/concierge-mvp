import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TextInput,
  TouchableOpacity,
  ScrollView,
  Modal,
  Alert,
  Platform,
  Linking,
  ActivityIndicator,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';

const BACKEND_URL = 'https://concierge-mvp-production.up.railway.app';
const SUPABASE_URL = 'https://dlzazepetcujlejyallw.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_uWb4Q61erccFqoXE7Xc5ig_nYeMW1Wk';

const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    storage: AsyncStorage,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

const CATEGORIES = [
  { id: 'dinner reservation', label: 'Dining' },
  { id: 'golf tee time', label: 'Tee times' },
  { id: 'fitness class', label: 'Classes' },
  { id: 'doctor appointment', label: 'Doctors' },
  { id: 'event tickets', label: 'Tickets' },
];

const PROVIDER_SETUP_STORAGE_KEY_PREFIX = 'concierge.provider-setup.v1';
const CATEGORY_PROVIDERS = {
  'dinner reservation': ['OpenTable', 'Resy', 'Yelp'],
  'golf tee time': ['TeeOff', 'Supreme Golf', 'Lightspeed Golf', 'ForeTees', 'TeeWire'],
  'fitness class': ['Mindbody', 'Classfit', 'Picktime', 'Setmore', 'Simplybook.me'],
  'doctor appointment': ['Zocdoc', 'Teladoc Health', 'MinuteClinic Virtual Care', 'Doctor on Demand'],
  'event tickets': ['TicketSource', 'Square ticketing and events directory'],
};
const EMPTY_PROVIDER_SETUP_PROGRESS = {
  signupPromptSeen: false,
  readyCategories: [],
  firstBookingPromptedCategories: [],
};
const CATEGORY_IDS = new Set(CATEGORIES.map((category) => category.id));

function parseProviderSetupProgress(raw) {
  if (!raw) return EMPTY_PROVIDER_SETUP_PROGRESS;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Saved provider setup preferences have an invalid format.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Saved provider setup preferences have an invalid format.');
  }
  const validCategoryList = (value) =>
    Array.isArray(value) && value.every((category) => CATEGORY_IDS.has(category));
  if (
    typeof parsed.signupPromptSeen !== 'boolean'
    || !validCategoryList(parsed.readyCategories)
    || !validCategoryList(parsed.firstBookingPromptedCategories)
  ) {
    throw new Error('Saved provider setup preferences have an invalid format.');
  }
  return {
    signupPromptSeen: parsed.signupPromptSeen,
    readyCategories: parsed.readyCategories,
    firstBookingPromptedCategories: parsed.firstBookingPromptedCategories,
  };
}

// Parses a Supabase auth link such as conciergemvp://reset#access_token=...&refresh_token=...&type=recovery
function parseAuthLink(url) {
  if (!url || !url.includes('#')) return null;
  const params = {};
  url.split('#')[1].split('&').forEach((pair) => {
    const [k, v = ''] = pair.split('=');
    if (k) params[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, ' '));
  });
  return params;
}

export default function App() {
  const [session, setSession] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authMode, setAuthMode] = useState('signin');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [newPassword, setNewPassword] = useState('');

  const [expoPushToken, setExpoPushToken] = useState('');
  const [bookingType, setBookingType] = useState('dinner reservation');
  const [channel, setChannel] = useState('voice');
  const [venueName, setVenueName] = useState('');
  const [venuePhone, setVenuePhone] = useState('');
  const [targetUrl, setTargetUrl] = useState('');
  const [portalUsername, setPortalUsername] = useState('');
  const [portalPassword, setPortalPassword] = useState('');
  const [targetDate, setTargetDate] = useState('2026-12-12');
  const [preferredTime, setPreferredTime] = useState('07:30 PM');
  const [fallbackWindow, setFallbackWindow] = useState('06:30 PM to 09:00 PM');
  const [partySize, setPartySize] = useState('2');
  const [extraDetails, setExtraDetails] = useState('');
  const [userName, setUserName] = useState('');
  const [userPhone, setUserPhone] = useState('');
  const [profileUserId, setProfileUserId] = useState(null);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [profileSaving, setProfileSaving] = useState(false);
  const [triggerAt, setTriggerAt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [bookings, setBookings] = useState([]);
  const [providerSetupProgress, setProviderSetupProgress] = useState(EMPTY_PROVIDER_SETUP_PROGRESS);
  const [providerSetupLoaded, setProviderSetupLoaded] = useState(false);
  const [providerSetupMode, setProviderSetupMode] = useState(null);
  const [providerSetupCategory, setProviderSetupCategory] = useState(null);
  const [selectedProviderCategories, setSelectedProviderCategories] = useState([]);

  const notificationListener = useRef();
  const responseListener = useRef();
  const profileReady = profileLoaded && profileUserId === session?.user?.id;

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session: currentSession } }) => {
      setSession(currentSession);
      setAuthLoading(false);
    });

    const { data: authSub } = supabase.auth.onAuthStateChange((_event, newSession) => {
      setSession(newSession);
    });

    return () => {
      authSub?.subscription?.unsubscribe();
    };
  }, []);

  useEffect(() => {
    let active = true;
    const userId = session?.user?.id;
    const accessToken = session?.access_token;

    Promise.resolve().then(async () => {
      if (!userId || !accessToken) {
        if (active) {
          setUserName('');
          setUserPhone('');
          setProfileUserId(null);
          setProfileLoaded(false);
        }
        return;
      }

      setProfileLoaded(false);
      try {
        const response = await fetch(`${BACKEND_URL}/profile`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (!response.ok) throw new Error('Saved contact info could not be loaded.');
        const profile = await response.json();
        if (!active) return;
        setUserName(profile.user_name || '');
        setUserPhone(profile.user_phone || '');
        setProfileUserId(userId);
      } catch (error) {
        if (active) {
          setUserName('');
          setUserPhone('');
          setProfileUserId(userId);
          Alert.alert('Contact Info Unavailable', error.message);
        }
      } finally {
        if (active) setProfileLoaded(true);
      }
    });

    return () => {
      active = false;
    };
  }, [session?.user?.id, session?.access_token]);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(async () => {
      const userId = session?.user?.id;
      if (!userId) {
        if (active) {
          setProviderSetupProgress(EMPTY_PROVIDER_SETUP_PROGRESS);
          setProviderSetupLoaded(false);
          setProviderSetupMode(null);
        }
        return;
      }

      const storageKey = `${PROVIDER_SETUP_STORAGE_KEY_PREFIX}.${userId}`;
      setProviderSetupLoaded(false);
      try {
        const stored = await AsyncStorage.getItem(storageKey);
        if (!active) return;
        try {
          const progress = parseProviderSetupProgress(stored);
          setProviderSetupProgress(progress);
          setSelectedProviderCategories(progress.readyCategories);
          setProviderSetupLoaded(true);
          setProviderSetupMode(progress.signupPromptSeen ? null : 'signup');
        } catch (error) {
          setProviderSetupProgress(EMPTY_PROVIDER_SETUP_PROGRESS);
          setSelectedProviderCategories([]);
          setProviderSetupLoaded(true);
          setProviderSetupMode('signup');
          Alert.alert(
            'Provider Setup Preferences',
            error instanceof Error ? error.message : 'Saved setup preferences could not be read.'
          );
        }
      } catch (error) {
        if (!active) return;
        setProviderSetupProgress(EMPTY_PROVIDER_SETUP_PROGRESS);
        setSelectedProviderCategories([]);
        setProviderSetupLoaded(true);
        setProviderSetupMode('signup');
        Alert.alert(
          'Provider Setup Unavailable',
          error instanceof Error ? error.message : 'Provider setup preferences could not be loaded.'
        );
      }
    });

    return () => {
      active = false;
    };
  }, [session?.user?.id]);

  const saveProviderSetupProgress = async (progress) => {
    if (!session?.user?.id) return false;
    const storageKey = `${PROVIDER_SETUP_STORAGE_KEY_PREFIX}.${session.user.id}`;
    try {
      await AsyncStorage.setItem(storageKey, JSON.stringify(progress));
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

  const finishSignupProviderSetup = async (saveSelectedCategories) => {
    const progress = {
      ...providerSetupProgress,
      signupPromptSeen: true,
      readyCategories: saveSelectedCategories
        ? selectedProviderCategories
        : providerSetupProgress.readyCategories,
    };
    await saveProviderSetupProgress(progress);
    setProviderSetupMode(null);
  };

  // Email links (confirm signup, reset password) open the app with tokens in the URL.
  useEffect(() => {
    const handleUrl = async (url) => {
      const params = parseAuthLink(url);
      if (!params) return;
      if (params.error_description) {
        Alert.alert('Link problem', params.error_description);
        return;
      }
      if (params.access_token && params.refresh_token) {
        const { error } = await supabase.auth.setSession({
          access_token: params.access_token,
          refresh_token: params.refresh_token,
        });
        if (error) {
          Alert.alert('Link problem', error.message);
          return;
        }
        if (params.type === 'recovery') setRecoveryMode(true);
      }
    };
    Linking.getInitialURL().then(handleUrl).catch(() => {});
    const sub = Linking.addEventListener('url', ({ url }) => handleUrl(url));
    return () => sub.remove();
  }, []);

  const fetchBookings = useCallback(async (activeSession) => {
    if (!activeSession?.access_token) return;
    try {
      const res = await fetch(`${BACKEND_URL}/bookings`, {
        headers: { Authorization: `Bearer ${activeSession.access_token}` },
      });
      if (res.ok) {
        const data = await res.json();
        setBookings(Array.isArray(data) ? data : []);
      }
    } catch (_error) {}
  }, []);

  const saveContactProfile = async () => {
    if (!session?.access_token || !profileReady) return;
    setProfileSaving(true);
    try {
      const response = await fetch(`${BACKEND_URL}/profile`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ user_name: userName, user_phone: userPhone }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || 'Contact info could not be saved.');
      setUserName(data.user_name || '');
      setUserPhone(data.user_phone || '');
      setProfileUserId(session.user.id);
      Alert.alert('Contact Info Saved', 'Your name and phone will be filled in for future bookings.');
    } catch (error) {
      Alert.alert('Contact Info Not Saved', error.message);
    } finally {
      setProfileSaving(false);
    }
  };

  const handleOpenIcsFile = useCallback(async (icsBase64, bookingId = 'booking') => {
    try {
      const fileUri = `${FileSystem.cacheDirectory}concierge_${bookingId}.ics`;
      await FileSystem.writeAsStringAsync(fileUri, icsBase64, {
        encoding: FileSystem.EncodingType.Base64,
      });
      const canShare = await Sharing.isAvailableAsync();
      if (canShare) {
        await Sharing.shareAsync(fileUri, {
          mimeType: 'text/calendar',
          dialogTitle: 'Add Event to Calendar',
          UTI: 'com.apple.ical.ics',
        });
      }
    } catch (_error) {
      Alert.alert('Calendar Error', 'Could not open the .ics calendar invite.');
    }
  }, []);

  const promptSaveCalendar = useCallback((icsBase64, bookingId) => {
    Alert.alert(
      'Confirmed!',
      'Would you like to add this event to your calendar now?',
      [
        { text: 'Later', style: 'cancel' },
        { text: 'Add to Calendar', onPress: () => handleOpenIcsFile(icsBase64, bookingId) },
      ]
    );
  }, [handleOpenIcsFile]);

  useEffect(() => {
    if (!session) {
      Promise.resolve().then(() => setBookings([]));
      return;
    }

    registerForPushNotificationsAsync().then((token) => {
      if (token) setExpoPushToken(token);
    });

    Promise.resolve().then(() => fetchBookings(session));
    const interval = setInterval(() => fetchBookings(session), 4000);

    notificationListener.current = Notifications.addNotificationReceivedListener((notification) => {
      fetchBookings(session);
      const data = notification.request.content.data;
      if (data?.ics_base64) {
        promptSaveCalendar(data.ics_base64, data.booking_id);
      }
    });

    responseListener.current = Notifications.addNotificationResponseReceivedListener((response) => {
      fetchBookings(session);
      const data = response.notification.request.content.data;
      if (data?.ics_base64) {
        handleOpenIcsFile(data.ics_base64, data.booking_id);
      }
    });

    return () => {
      clearInterval(interval);
      notificationListener.current?.remove();
      responseListener.current?.remove();
    };
  }, [session, fetchBookings, promptSaveCalendar, handleOpenIcsFile]);

  const handleSelectCategory = (catId) => {
    setBookingType(catId);
    // Automatically suggest the best default channel per category
    if (catId === 'event tickets') {
      setChannel('web');
    } else if (catId === 'doctor appointment') {
      setChannel('voice');
    }
  };

  const handleAuthSubmit = async () => {
    if (!authEmail || !authPassword) {
      Alert.alert('Missing Credentials', 'Enter both your email and password.');
      return;
    }
    setAuthBusy(true);
    try {
      if (authMode === 'signup') {
        const { data, error } = await supabase.auth.signUp({
          email: authEmail.trim(),
          password: authPassword,
          options: { emailRedirectTo: 'conciergemvp://' },
        });
        if (error) throw error;
        if (!data.session) {
          Alert.alert('Check Your Email', 'Confirm your signup email, then sign in.');
          setAuthMode('signin');
        }
      } else {
        const { error } = await supabase.auth.signInWithPassword({
          email: authEmail.trim(),
          password: authPassword,
        });
        if (error) throw error;
      }
    } catch (err) {
      Alert.alert('Authentication Error', err.message);
    } finally {
      setAuthBusy(false);
    }
  };

  const handleForgotPassword = async () => {
    if (!authEmail.trim()) {
      Alert.alert('Enter your email', 'Type your email above, then tap Forgot password again.');
      return;
    }
    setAuthBusy(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(authEmail.trim(), {
        redirectTo: 'conciergemvp://reset',
      });
      if (error) throw error;
      Alert.alert('Check your email', 'If that email has an account, we sent a link to reset your password.');
    } catch (err) {
      Alert.alert('Reset Error', err.message);
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSetNewPassword = async () => {
    if (newPassword.length < 6) {
      Alert.alert('Password too short', 'Use at least 6 characters.');
      return;
    }
    setAuthBusy(true);
    try {
      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) throw error;
      setNewPassword('');
      setRecoveryMode(false);
      Alert.alert('Password updated', 'You are signed in with your new password.');
    } catch (err) {
      Alert.alert('Update Error', err.message);
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    await supabase.auth.signOut();
    setSession(null);
  };



  const startFoundingCheckout = async () => {
    if (!session?.access_token) return;
    try {
      const res = await fetch(`${BACKEND_URL}/billing/founding-checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ user_email: session.user?.email || '' }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Checkout failed');
      if (data.checkout_url) {
        await Linking.openURL(data.checkout_url);
      }
    } catch (err) {
      Alert.alert('Checkout Error', err.message);
    }
  };

  const submitBooking = async (allowNoAlerts = false, skipProviderSetupPrompt = false) => {
    if (!profileReady) {
      Alert.alert('Contact Info Loading', 'Please wait for your saved contact info to load.');
      return;
    }
    if (!userName || !userPhone || !venueName) {
      Alert.alert('Missing Info', 'Please enter your name, phone, and venue/clinic/event name.');
      return;
    }
    if (channel === 'voice' && !venuePhone) {
      Alert.alert('Missing Phone', 'Please enter the venue, clinic, or box office phone number.');
      return;
    }
    if (channel === 'web' && !targetUrl) {
      Alert.alert('Missing URL', 'Please enter the booking or ticket URL for Web Sniping.');
      return;
    }

    if (!providerSetupLoaded) {
      Alert.alert('Provider Setup Loading', 'Please wait for provider setup preferences to load.');
      return;
    }
    if (
      !skipProviderSetupPrompt
      && !providerSetupProgress.readyCategories.includes(bookingType)
      && !providerSetupProgress.firstBookingPromptedCategories.includes(bookingType)
    ) {
      setProviderSetupCategory(bookingType);
      setProviderSetupMode('first-booking');
      return;
    }

    if (!expoPushToken && !allowNoAlerts) {
      Alert.alert(
        'Alerts are off',
        'We could not get a push token, so you will not be notified when the booking is confirmed. Enable notifications for Concierge in Settings, or continue and check "My Private Bookings" yourself.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Book without alerts', onPress: () => submitBooking(true, skipProviderSetupPrompt) },
        ]
      );
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        user_name: userName,
        user_phone: userPhone,
        user_email: session?.user?.email || 'guest@example.com',
        expo_push_token: expoPushToken || '',
        booking_type: bookingType,
        channel,
        venue_name: venueName,
        venue_phone: venuePhone,
        target_url: targetUrl,
        portal_username: portalUsername,
        portal_password: portalPassword,
        target_date: targetDate,
        preferred_time: preferredTime,
        fallback_window: fallbackWindow,
        party_size: parseInt(partySize, 10) || 1,
        extra_details: extraDetails,
        trigger_at: triggerAt.trim() ? triggerAt.trim() : null,
      };

      const res = await fetch(`${BACKEND_URL}/bookings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify(payload),
      });

      const rawText = await res.text();
      const json = rawText ? JSON.parse(rawText) : {};
      if (!res.ok) throw new Error(json.detail || `HTTP ${res.status} error`);

      await fetchBookings(session);
      Alert.alert(
        'Concierge Dispatched',
        channel === 'web'
          ? `Web sniper queued for ${venueName}. Watch "My Private Bookings" below.`
          : `Voice AI calling ${venueName}. Watch "My Private Bookings" below.`
      );
    } catch (error) {
      Alert.alert('Request Error', error.message);
    } finally {
      setSubmitting(false);
    }
  };

  const finishFirstBookingProviderSetup = async (markReady, continueBooking) => {
    if (!providerSetupCategory) {
      setProviderSetupMode(null);
      return;
    }
    const category = providerSetupCategory;
    const progress = {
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
    if (continueBooking) await submitBooking(false, true);
  };

  const getVenueLabel = () => {
    if (bookingType === 'doctor appointment') return 'Doctor / Clinic / Hospital Name';
    if (bookingType === 'fitness class') return 'Fitness Studio / Gym Name';
    if (bookingType === 'event tickets') return 'Event / Concert / Team / Venue Name';
    if (bookingType === 'golf tee time') return 'Golf Course Name';
    return 'Restaurant Name';
  };

  const getVenuePlaceholder = () => {
    if (bookingType === 'doctor appointment') return 'e.g., Northwestern Primary Care, Rush Dental';
    if (bookingType === 'fitness class') return "e.g., Barry's River North, Solidcore, SoulCycle";
    if (bookingType === 'event tickets') return 'e.g., United Center, Chicago Theatre, Salt Shed';
    if (bookingType === 'golf tee time') return 'e.g., Sydney R. Marovitz, Jackson Park';
    return 'e.g., Monteverde, Rose Mary, Bavetteâ€™s';
  };

  const getQuantityLabel = () => {
    if (bookingType === 'event tickets') return 'Ticket Qty';
    if (bookingType === 'fitness class') return 'Class Spots';
    if (bookingType === 'doctor appointment') return 'Patients';
    if (bookingType === 'golf tee time') return 'Golfers';
    return 'Party Size';
  };

  const getExtraPlaceholder = () => {
    if (bookingType === 'doctor appointment') return 'DOB (MM/DD/YYYY), Insurance Carrier, Reason for Visit';
    if (bookingType === 'fitness class') return 'Class name, Instructor, Bike/Mat # preference';
    if (bookingType === 'event tickets') return 'Presale code, Section/Floor tier, Max price/ticket';
    if (bookingType === 'golf tee time') return 'Walking or Riding Cart, 9 or 18 holes';
    return 'Seating preference (Main Dining, Patio, Bar)';
  };

  const getStatusBadgeStyle = (status) => {
    switch (status) {
      case 'confirmed':
        return { bg: '#DCFCE7', text: '#166534' };
      case 'calling':
      case 'sniping_web':
      case 'retrying':
      case 'scheduled':
        return { bg: '#FEF9C3', text: '#854D0E' };
      default:
        return { bg: '#FEE2E2', text: '#991B1B' };
    }
  };

  if (authLoading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color="#0F172A" />
      </View>
    );
  }

  if (recoveryMode && session) {
    return (
      <ScrollView contentContainerStyle={styles.authContainer}>
        <Text style={styles.header}>AI Concierge</Text>
        <View style={styles.authCard}>
          <Text style={styles.authTitle}>Set a New Password</Text>
          <Text style={styles.label}>New password</Text>
          <TextInput
            style={styles.input}
            placeholder="Minimum 6 characters"
            value={newPassword}
            onChangeText={setNewPassword}
            secureTextEntry
          />
          <TouchableOpacity
            style={[styles.submitBtn, authBusy && { opacity: 0.6 }]}
            onPress={handleSetNewPassword}
            disabled={authBusy}
          >
            <Text style={styles.submitText}>{authBusy ? 'Please wait...' : 'Update Password'}</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    );
  }

  if (!session) {
    return (
      <ScrollView contentContainerStyle={styles.authContainer}>
        <Text style={styles.header}>AI Concierge</Text>
        <Text style={styles.subHeader}>Founding Member Portal • Dining, Golf, Classes, Doctors & Tickets</Text>

        <View style={styles.authCard}>
          <Text style={styles.authTitle}>
            {authMode === 'signin' ? 'Sign In to Your Account' : 'Create Founding Member Account'}
          </Text>

          <Text style={styles.label}>Email</Text>
          <TextInput
            style={styles.input}
            placeholder="you@example.com"
            value={authEmail}
            onChangeText={setAuthEmail}
            keyboardType="email-address"
            autoCapitalize="none"
          />

          <Text style={styles.label}>Password</Text>
          <TextInput
            style={styles.input}
            placeholder="Minimum 6 characters"
            value={authPassword}
            onChangeText={setAuthPassword}
            secureTextEntry
          />

          <TouchableOpacity
            style={[styles.submitBtn, authBusy && { opacity: 0.6 }]}
            onPress={handleAuthSubmit}
            disabled={authBusy}
          >
            <Text style={styles.submitText}>
              {authBusy ? 'Please wait...' : authMode === 'signin' ? 'Sign In' : 'Create Account'}
            </Text>
          </TouchableOpacity>

          {authMode === 'signin' && (
            <TouchableOpacity onPress={handleForgotPassword} style={styles.switchAuthBtn} disabled={authBusy}>
              <Text style={styles.switchAuthText}>Forgot password?</Text>
            </TouchableOpacity>
          )}

          <TouchableOpacity
            onPress={() => setAuthMode(authMode === 'signin' ? 'signup' : 'signin')}
            style={styles.switchAuthBtn}
          >
            <Text style={styles.switchAuthText}>
              {authMode === 'signin'
                ? "Don't have an account? Sign Up"
                : 'Already have an account? Sign In'}
            </Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <View style={styles.headerRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.header}>AI Concierge</Text>
          <Text style={styles.subHeader}>{session.user?.email}</Text>
        </View>
        <TouchableOpacity style={styles.vipBtn} onPress={startFoundingCheckout}>
          <Text style={styles.vipBtnText}>Founding $99/yr</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.logoutBtn} onPress={handleSignOut}>
          <Text style={styles.logoutText}>Out</Text>
        </TouchableOpacity>
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.catScroll}>
        <View style={styles.toggleRow}>
          {CATEGORIES.map((cat) => (
            <TouchableOpacity
              key={cat.id}
              style={[styles.toggleBtn, bookingType === cat.id && styles.toggleBtnActive]}
              onPress={() => handleSelectCategory(cat.id)}
            >
              <Text style={[styles.toggleText, bookingType === cat.id && styles.toggleTextActive]}>
                {cat.label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </ScrollView>

      <View style={styles.toggleRow}>
        {[
          { id: 'voice', label: 'VOICE AI CALL' },
          { id: 'web', label: 'WEB PORTAL SNIPE' },
        ].map((ch) => (
          <TouchableOpacity
            key={ch.id}
            style={[styles.channelBtn, channel === ch.id && styles.channelBtnActive]}
            onPress={() => setChannel(ch.id)}
          >
            <Text style={[styles.toggleText, channel === ch.id && styles.toggleTextActive]}>
              {ch.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      <Text style={styles.label}>{getVenueLabel()}</Text>
      <TextInput
        style={styles.input}
        placeholder={getVenuePlaceholder()}
        value={venueName}
        onChangeText={setVenueName}
      />

      {channel === 'voice' ? (
        <>
          <Text style={styles.label}>Phone Number (E.164 format)</Text>
          <TextInput
            style={styles.input}
            placeholder="+13134505955"
            value={venuePhone}
            onChangeText={setVenuePhone}
            keyboardType="phone-pad"
          />
        </>
      ) : (
        <>
          <Text style={styles.label}>Booking / Ticket Portal URL</Text>
          <TextInput
            style={styles.input}
            placeholder="https://resy.com/... or https://ticketmaster.com/..."
            value={targetUrl}
            onChangeText={setTargetUrl}
            autoCapitalize="none"
          />
          <View style={styles.row}>
            <View style={styles.half}>
              <Text style={styles.label}>Portal Email / Login</Text>
              <TextInput
                style={styles.input}
                value={portalUsername}
                onChangeText={setPortalUsername}
                autoCapitalize="none"
              />
            </View>
            <View style={styles.half}>
              <Text style={styles.label}>Portal Password</Text>
              <TextInput
                style={styles.input}
                value={portalPassword}
                onChangeText={setPortalPassword}
                secureTextEntry
              />
            </View>
          </View>
        </>
      )}

      <View style={styles.row}>
        <View style={styles.half}>
          <Text style={styles.label}>Date (YYYY-MM-DD)</Text>
          <TextInput style={styles.input} value={targetDate} onChangeText={setTargetDate} />
        </View>
        <View style={styles.half}>
          <Text style={styles.label}>{getQuantityLabel()}</Text>
          <TextInput
            style={styles.input}
            value={partySize}
            onChangeText={setPartySize}
            keyboardType="numeric"
          />
        </View>
      </View>

      <View style={styles.row}>
        <View style={styles.half}>
          <Text style={styles.label}>Preferred Time</Text>
          <TextInput style={styles.input} value={preferredTime} onChangeText={setPreferredTime} />
        </View>
        <View style={styles.half}>
          <Text style={styles.label}>Fallback Window</Text>
          <TextInput
            style={styles.input}
            value={fallbackWindow}
            onChangeText={setFallbackWindow}
          />
        </View>
      </View>

      <Text style={styles.label}>Special Instructions / Presale / Intake Details</Text>
      <TextInput
        style={styles.input}
        placeholder={getExtraPlaceholder()}
        value={extraDetails}
        onChangeText={setExtraDetails}
      />

      <Text style={styles.label}>Exact Drop Timestamp (Optional ISO, blank = Now)</Text>
      <TextInput
        style={styles.input}
        placeholder="2026-12-12T06:59:58"
        value={triggerAt}
        onChangeText={setTriggerAt}
      />

      <Text style={styles.sectionTitle}>Your Contact Info (Used on Booking)</Text>
      <TextInput
        style={styles.input}
        placeholder="Full Name (e.g., Mr. Fox)"
        value={profileReady ? userName : ''}
        onChangeText={setUserName}
        editable={profileReady && !profileSaving}
      />
      <TextInput
        style={styles.input}
        placeholder="Callback Phone (+13134505955)"
        value={profileReady ? userPhone : ''}
        onChangeText={setUserPhone}
        keyboardType="phone-pad"
        editable={profileReady && !profileSaving}
      />
      <TouchableOpacity
        style={[styles.setupSecondaryBtn, (!profileLoaded || profileSaving) && { opacity: 0.6 }]}
        onPress={saveContactProfile}
        disabled={!profileReady || profileSaving}
      >
        <Text style={styles.setupSecondaryText}>
          {profileSaving ? 'Saving...' : 'Save Contact Info'}
        </Text>
      </TouchableOpacity>

      <TouchableOpacity
        style={[styles.submitBtn, submitting && { opacity: 0.6 }]}
        onPress={() => submitBooking()}
        disabled={submitting}
      >
        <Text style={styles.submitText}>
          {submitting
            ? 'Dispatching...'
            : channel === 'web'
            ? 'Launch Web Sniper'
            : 'Book via Voice AI Concierge'}
        </Text>
      </TouchableOpacity>

      <View style={styles.bookingsHeaderRow}>
        <Text style={styles.sectionTitle}>My Private Bookings</Text>
        <TouchableOpacity onPress={() => fetchBookings(session)}>
          <Text style={styles.refreshLink}>Refresh</Text>
        </TouchableOpacity>
      </View>

      {bookings.length === 0 ? (
        <Text style={styles.emptyText}>No bookings yet for your account.</Text>
      ) : (
        bookings.map((item) => {
          const badge = getStatusBadgeStyle(item.status);
          return (
            <View key={item.id} style={styles.card}>
              <View style={styles.cardTop}>
                <Text style={styles.cardTitle}>{item.venue_name}</Text>
                <View style={[styles.badge, { backgroundColor: badge.bg }]}>
                  <Text style={[styles.badgeText, { color: badge.text }]}>
                    {(item.status || 'unknown').toUpperCase()}
                  </Text>
                </View>
              </View>
              <Text style={styles.cardDetail}>
                {item.booking_type.toUpperCase()} ({(item.channel || 'voice').toUpperCase()}) • {item.target_date}
              </Text>
              <Text style={styles.cardDetail}>
                Time: {item.booked_time ? `${item.booked_time} (Confirmed)` : `${item.preferred_time} (Requested)`}
              </Text>
              {item.confirmation_number ? (
                <Text style={styles.cardConf}>Confirmation #: {item.confirmation_number}</Text>
              ) : null}
              {item.notes ? <Text style={styles.cardNotes}>{item.notes}</Text> : null}

              {item.ics_base64 ? (
                <TouchableOpacity
                  style={styles.calBtn}
                  onPress={() => handleOpenIcsFile(item.ics_base64, item.id)}
                >
                  <Text style={styles.calBtnText}>Add to Calendar (.ics)</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          );
        })
      )}

      <Modal
        visible={providerSetupMode !== null}
        transparent
        animationType="slide"
        onRequestClose={() => {
          if (providerSetupMode === 'signup') {
            finishSignupProviderSetup(false);
          } else if (providerSetupMode === 'first-booking') {
            finishFirstBookingProviderSetup(false, false);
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
                  providerSetupMode === 'signup' || category.id === providerSetupCategory
                ))
                .map((category) => {
                  const isReady = providerSetupMode === 'signup'
                    ? selectedProviderCategories.includes(category.id)
                    : providerSetupProgress.readyCategories.includes(category.id);
                  return (
                    <TouchableOpacity
                      key={category.id}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: isReady }}
                      style={styles.setupCategoryCard}
                      onPress={() => {
                        if (providerSetupMode === 'signup') {
                          setSelectedProviderCategories((selected) => (
                            selected.includes(category.id)
                              ? selected.filter((value) => value !== category.id)
                              : [...selected, category.id]
                          ));
                        }
                      }}
                      disabled={providerSetupMode !== 'signup'}
                    >
                      <Text style={styles.setupCategoryTitle}>
                        {isReady ? '✓ ' : ''}{category.label}
                      </Text>
                      <Text style={styles.setupProviderNames}>
                        {CATEGORY_PROVIDERS[category.id].join(' · ')}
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
                    style={styles.setupSecondaryBtn}
                    onPress={() => finishSignupProviderSetup(false)}
                  >
                    <Text style={styles.setupSecondaryText}>Set up later</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.setupPrimaryBtn}
                    onPress={() => finishSignupProviderSetup(true)}
                  >
                    <Text style={styles.submitText}>Continue</Text>
                  </TouchableOpacity>
                </>
              ) : (
                <>
                  <TouchableOpacity
                    style={styles.setupSecondaryBtn}
                    onPress={() => finishFirstBookingProviderSetup(false, true)}
                  >
                    <Text style={styles.setupSecondaryText}>Continue without setup</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.setupPrimaryBtn}
                    onPress={() => finishFirstBookingProviderSetup(true, true)}
                  >
                    <Text style={styles.submitText}>Account set up</Text>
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

async function registerForPushNotificationsAsync() {
  if (!Device.isDevice) return null;
  const { status: existingStatus } = await Notifications.getPermissionsAsync();
  let finalStatus = existingStatus;
  if (existingStatus !== 'granted') {
    const { status } = await Notifications.requestPermissionsAsync();
    finalStatus = status;
  }
  if (finalStatus !== 'granted') return null;
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('default', {
      name: 'default',
      importance: AndroidImportance.MAX,
    });
  }
  try {
    const tokenData = await Notifications.getExpoPushTokenAsync();
    return tokenData.data;
  } catch (_error) {
    return null;
  }
}

const styles = StyleSheet.create({
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#F8FAFC' },
  authContainer: { padding: 24, paddingTop: 90, backgroundColor: '#F8FAFC', flexGrow: 1 },
  authCard: {
    backgroundColor: '#FFF',
    borderRadius: 14,
    padding: 20,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginTop: 20,
  },
  authTitle: { fontSize: 18, fontWeight: '700', color: '#0F172A', marginBottom: 16 },
  switchAuthBtn: { marginTop: 14, alignItems: 'center' },
  switchAuthText: { fontSize: 14, color: '#2563EB', fontWeight: '600' },
  container: { padding: 20, paddingTop: 55, paddingBottom: 60, backgroundColor: '#F8FAFC', flexGrow: 1 },
  headerRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 18, gap: 8 },
  header: { fontSize: 24, fontWeight: '800', color: '#0F172A' },
  subHeader: { fontSize: 12, color: '#475569' },
  vipBtn: { backgroundColor: '#D97706', paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8 },
  vipBtnText: { color: '#FFF', fontSize: 11, fontWeight: '800' },
  logoutBtn: { backgroundColor: '#E2E8F0', paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8 },
  logoutText: { color: '#0F172A', fontSize: 11, fontWeight: '700' },
  sectionTitle: { fontSize: 16, fontWeight: '700', color: '#0F172A', marginTop: 15, marginBottom: 8 },
  catScroll: { marginBottom: 10 },
  toggleRow: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  toggleBtn: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    alignItems: 'center',
    backgroundColor: '#FFF',
  },
  toggleBtnActive: { backgroundColor: '#0F172A', borderColor: '#0F172A' },
  channelBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    alignItems: 'center',
    backgroundColor: '#F1F5F9',
  },
  channelBtnActive: { backgroundColor: '#2563EB', borderColor: '#2563EB' },
  toggleText: { fontSize: 11, fontWeight: '700', color: '#334155' },
  toggleTextActive: { color: '#FFF' },
  label: { fontSize: 12, fontWeight: '600', color: '#334155', marginBottom: 4 },
  input: {
    backgroundColor: '#FFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 8,
    padding: 12,
    marginBottom: 12,
    fontSize: 15,
  },
  row: { flexDirection: 'row', gap: 10 },
  half: { flex: 1 },
  submitBtn: {
    backgroundColor: '#16A34A',
    paddingVertical: 16,
    borderRadius: 10,
    alignItems: 'center',
    marginTop: 10,
    marginBottom: 20,
  },
  submitText: { color: '#FFF', fontSize: 16, fontWeight: '700' },
  setupModalOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(15, 23, 42, 0.5)',
  },
  setupSheet: {
    backgroundColor: '#FFF',
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    paddingHorizontal: 16,
    paddingTop: 20,
    paddingBottom: 28,
    maxHeight: '85%',
  },
  setupTitle: { fontSize: 20, fontWeight: '700', color: '#0F172A', marginBottom: 8 },
  setupDescription: { color: '#334155', fontSize: 13, lineHeight: 19, marginBottom: 12 },
  setupCategoryList: { flexGrow: 0 },
  setupCategoryCard: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 10,
    padding: 12,
    marginBottom: 8,
  },
  setupCategoryTitle: { fontSize: 15, fontWeight: '700', color: '#0F172A' },
  setupProviderNames: { color: '#334155', fontSize: 13, lineHeight: 18, marginTop: 4 },
  setupReadyHint: { color: '#2563EB', fontSize: 12, marginTop: 6 },
  setupActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 8 },
  setupSecondaryBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: 'center',
    backgroundColor: '#E2E8F0',
  },
  setupSecondaryText: { color: '#0F172A', fontSize: 13, fontWeight: '600' },
  setupPrimaryBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: 'center',
    backgroundColor: '#16A34A',
  },
  bookingsHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10 },
  refreshLink: { fontSize: 14, fontWeight: '600', color: '#2563EB' },
  emptyText: { fontSize: 14, color: '#64748B', fontStyle: 'italic', marginBottom: 20 },
  card: {
    backgroundColor: '#FFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    padding: 14,
    marginBottom: 12,
  },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  cardTitle: { fontSize: 16, fontWeight: '700', color: '#0F172A', flex: 1, marginRight: 8 },
  badge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  badgeText: { fontSize: 11, fontWeight: '800' },
  cardDetail: { fontSize: 13, color: '#334155', marginBottom: 3 },
  cardConf: { fontSize: 13, fontWeight: '700', color: '#166534', marginTop: 4 },
  cardNotes: { fontSize: 12, color: '#475569', marginTop: 4 },
  calBtn: {
    backgroundColor: '#0F172A',
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: 'center',
    marginTop: 10,
  },
  calBtnText: { color: '#FFF', fontSize: 13, fontWeight: '700' },
});