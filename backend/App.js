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
import * as WebBrowser from 'expo-web-browser';

const BACKEND_URL = 'https://concierge-mvp-production.up.railway.app';
const SUPABASE_URL = 'https://dlzazepetcujlejyallw.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_uWb4Q61erccFqoXE7Xc5ig_nYeMW1Wk';
const AUTH_REDIRECT_URL = 'conciergemvp://auth/callback';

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
  { id: 'golf tee time', label: 'Golf' },
  { id: 'fitness class', label: 'Classes' },
  { id: 'doctor appointment', label: 'Doctors' },
  { id: 'event tickets', label: 'Tickets' },
];

const SERVICE_PROVIDERS = [
  { id: 'resy', name: 'Resy', category: 'Dining' },
  { id: 'opentable', name: 'OpenTable', category: 'Dining' },
  { id: 'yelp', name: 'Yelp', category: 'Dining' },
  { id: 'foreup', name: 'ForeUP', category: 'Golf' },
  { id: 'mindbody', name: 'Mindbody', category: 'Classes' },
  { id: 'teladoc', name: 'Teladoc', category: 'Doctors' },
  { id: 'zocdoc', name: 'Zocdoc', category: 'Doctors' },
  { id: 'ticketsource', name: 'TicketSource', category: 'Tickets' },
  { id: 'ticketmaster', name: 'Ticketmaster', category: 'Tickets' },
];

WebBrowser.maybeCompleteAuthSession();

// Parses either Supabase PKCE callback URLs or email links with token fragments.
function parseAuthLink(url) {
  if (!url) return null;
  const params = {};
  const query = url.split('?')[1]?.split('#')[0] || '';
  const fragment = url.split('#')[1] || '';
  `${query}&${fragment}`.split('&').forEach((pair) => {
    const [k, v = ''] = pair.split('=');
    if (k) params[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, ' '));
  });
  return Object.keys(params).length ? params : null;
}

const handledAuthCodes = new Set();

async function completeAuthLink(url) {
  const params = parseAuthLink(url);
  if (!params) return null;
  if (params.error_description) throw new Error(params.error_description);

  if (params.code && !handledAuthCodes.has(params.code)) {
    handledAuthCodes.add(params.code);
    const { error } = await supabase.auth.exchangeCodeForSession(params.code);
    if (error) {
      handledAuthCodes.delete(params.code);
      throw error;
    }
  } else if (params.access_token && params.refresh_token) {
    const { error } = await supabase.auth.setSession({
      access_token: params.access_token,
      refresh_token: params.refresh_token,
    });
    if (error) throw error;
  }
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
  const [userEmail, setUserEmail] = useState('');
  const [userPhone, setUserPhone] = useState('');
  const [providersUsing, setProvidersUsing] = useState([]);
  const [providersInterested, setProvidersInterested] = useState([]);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileModalVisible, setProfileModalVisible] = useState(false);
  const [triggerAt, setTriggerAt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [bookings, setBookings] = useState([]);

  const notificationListener = useRef();
  const responseListener = useRef();
  const profilePromptedUser = useRef(null);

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
          setUserEmail('');
          setUserPhone('');
          setProvidersUsing([]);
          setProvidersInterested([]);
          setProfileLoaded(false);
          setProfileModalVisible(false);
        }
        return;
      }

      setProfileLoaded(false);
      try {
        const response = await fetch(`${BACKEND_URL}/profile`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        const profile = await response.json();
        if (!response.ok) throw new Error(profile.detail || 'Saved profile could not be loaded.');
        if (!active) return;

        const email = profile.user_email || session.user?.email || '';
        setUserName(profile.user_name || '');
        setUserEmail(email);
        setUserPhone(profile.user_phone || '');
        setProvidersUsing(profile.providers_using || []);
        setProvidersInterested(profile.providers_interested || []);
        setProfileLoaded(true);

        if (
          (!profile.user_name || !profile.user_phone || !email)
          && profilePromptedUser.current !== userId
        ) {
          profilePromptedUser.current = userId;
          setProfileModalVisible(true);
        }
      } catch (error) {
        if (active) {
          setProfileLoaded(true);
          Alert.alert('Profile Unavailable', error.message);
        }
      }
    });

    return () => {
      active = false;
    };
  }, [session?.user?.id, session?.user?.email, session?.access_token]);

  // Email links (confirm signup, reset password) open the app with tokens in the URL.
  useEffect(() => {
    const handleUrl = async (url) => {
      try {
        const params = await completeAuthLink(url);
        if (params?.type === 'recovery') setRecoveryMode(true);
      } catch (error) {
        Alert.alert('Link problem', error.message);
      }
    };
    Linking.getInitialURL().then(handleUrl).catch(() => {});
    const sub = Linking.addEventListener('url', ({ url }) => handleUrl(url));
    return () => sub.remove();
  }, []);

  const fetchBookings = useCallback(async (activeSession = session) => {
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
  }, [session]);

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

    fetchBookings(session);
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

  const handleOAuthSignIn = async (provider) => {
    setAuthBusy(true);
    try {
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider,
        options: { redirectTo: AUTH_REDIRECT_URL, skipBrowserRedirect: true },
      });
      if (error) throw error;
      if (!data.url) throw new Error('The sign-in provider did not return an authorization URL.');

      const result = await WebBrowser.openAuthSessionAsync(data.url, AUTH_REDIRECT_URL);
      if (result.type === 'success') {
        const params = await completeAuthLink(result.url);
        if (params?.error) throw new Error(params.error_description || 'Sign-in was not completed.');
      }
    } catch (error) {
      Alert.alert('Sign-In Error', error.message || 'Could not sign in with this provider.');
    } finally {
      setAuthBusy(false);
    }
  };

  const saveProfile = async () => {
    if (!session?.access_token) return;
    if (!userName.trim() || !userEmail.trim() || !userPhone.trim()) {
      Alert.alert('Complete Your Contact Info', 'Enter your name, email, and phone number to continue.');
      return;
    }

    setProfileSaving(true);
    try {
      const response = await fetch(`${BACKEND_URL}/profile`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          user_name: userName.trim(),
          user_email: userEmail.trim(),
          user_phone: userPhone.trim(),
          providers_using: providersUsing,
          providers_interested: providersInterested,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || 'Your profile could not be saved.');
      setUserName(data.user_name || '');
      setUserEmail(data.user_email || '');
      setUserPhone(data.user_phone || '');
      setProvidersUsing(data.providers_using || []);
      setProvidersInterested(data.providers_interested || []);
      profilePromptedUser.current = session.user.id;
      setProfileModalVisible(false);
      Alert.alert('Profile Saved', 'Your contact details will be used to prefill future bookings.');
    } catch (error) {
      Alert.alert('Profile Not Saved', error.message || 'Your profile could not be saved.');
    } finally {
      setProfileSaving(false);
    }
  };

  const setProviderPreference = (providerId, preference) => {
    if (preference === 'using') {
      setProvidersUsing((current) => current.includes(providerId)
        ? current.filter((id) => id !== providerId)
        : [...current, providerId]);
      setProvidersInterested((current) => current.filter((id) => id !== providerId));
      return;
    }

    setProvidersInterested((current) => current.includes(providerId)
      ? current.filter((id) => id !== providerId)
      : [...current, providerId]);
    setProvidersUsing((current) => current.filter((id) => id !== providerId));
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

  const promptSaveCalendar = (icsBase64, bookingId) => {
    Alert.alert(
      'Confirmed!',
      'Would you like to add this event to your calendar now?',
      [
        { text: 'Later', style: 'cancel' },
        { text: 'Add to Calendar', onPress: () => handleOpenIcsFile(icsBase64, bookingId) },
      ]
    );
  };

  const handleOpenIcsFile = async (icsBase64, bookingId = 'booking') => {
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
    } catch (err) {
      Alert.alert('Calendar Error', 'Could not open the .ics calendar invite.');
    }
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

  const submitBooking = async (allowNoAlerts = false) => {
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

    if (!expoPushToken && !allowNoAlerts) {
      Alert.alert(
        'Alerts are off',
        'We could not get a push token, so you will not be notified when the booking is confirmed. Enable notifications for Concierge in Settings, or continue and check "My Private Bookings" yourself.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Book without alerts', onPress: () => submitBooking(true) },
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

          <Text style={styles.authDivider}>or continue with</Text>
          <View style={styles.socialAuthRow}>
            <TouchableOpacity
              style={[styles.socialAuthBtn, authBusy && { opacity: 0.6 }]}
              onPress={() => handleOAuthSignIn('apple')}
              disabled={authBusy}
            >
              <Text style={styles.socialAuthText}>Apple</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.socialAuthBtn, authBusy && { opacity: 0.6 }]}
              onPress={() => handleOAuthSignIn('google')}
              disabled={authBusy}
            >
              <Text style={styles.socialAuthText}>Google</Text>
            </TouchableOpacity>
          </View>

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
        <TouchableOpacity
          style={styles.profileBtn}
          onPress={() => setProfileModalVisible(true)}
          disabled={!profileLoaded}
        >
          <Text style={styles.profileBtnText}>Profile</Text>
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
        placeholder="Full name"
        value={userName}
        onChangeText={setUserName}
      />
      <TextInput
        style={styles.input}
        placeholder="Contact email"
        value={userEmail}
        onChangeText={setUserEmail}
        keyboardType="email-address"
        autoCapitalize="none"
      />
      <TextInput
        style={styles.input}
        placeholder="Callback Phone (+13134505955)"
        value={userPhone}
        onChangeText={setUserPhone}
        keyboardType="phone-pad"
      />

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
        visible={profileModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setProfileModalVisible(false)}
      >
        <View style={styles.profileModalBackdrop}>
          <ScrollView contentContainerStyle={styles.profileModal} keyboardShouldPersistTaps="handled">
            <Text style={styles.profileModalTitle}>Your Concierge Profile</Text>
            <Text style={styles.profileModalDescription}>
              Add contact details for bookings, then mark the services you use or may want to use.
            </Text>
            <Text style={styles.label}>Name</Text>
            <TextInput
              style={styles.input}
              placeholder="Full name"
              value={userName}
              onChangeText={setUserName}
              editable={!profileSaving}
            />
            <Text style={styles.label}>Contact email</Text>
            <TextInput
              style={styles.input}
              placeholder="you@example.com"
              value={userEmail}
              onChangeText={setUserEmail}
              keyboardType="email-address"
              autoCapitalize="none"
              editable={!profileSaving}
            />
            <Text style={styles.label}>Phone</Text>
            <TextInput
              style={styles.input}
              placeholder="+13134505955"
              value={userPhone}
              onChangeText={setUserPhone}
              keyboardType="phone-pad"
              editable={!profileSaving}
            />
            <Text style={styles.sectionTitle}>Services</Text>
            <Text style={styles.profileModalDescription}>
              Choose “Use” for services you already use or “Later” to save your interest.
            </Text>
            {SERVICE_PROVIDERS.map((provider) => (
              <View key={provider.id} style={styles.providerPreferenceRow}>
                <View style={styles.providerMeta}>
                  <Text style={styles.providerName}>{provider.name}</Text>
                  <Text style={styles.providerCategory}>{provider.category}</Text>
                </View>
                <View style={styles.providerChoiceRow}>
                  <TouchableOpacity
                    style={[
                      styles.providerChoice,
                      providersUsing.includes(provider.id) && styles.providerChoiceActive,
                    ]}
                    onPress={() => setProviderPreference(provider.id, 'using')}
                    disabled={profileSaving}
                  >
                    <Text style={[
                      styles.providerChoiceText,
                      providersUsing.includes(provider.id) && styles.providerChoiceTextActive,
                    ]}>Use</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[
                      styles.providerChoice,
                      providersInterested.includes(provider.id) && styles.providerChoiceActive,
                    ]}
                    onPress={() => setProviderPreference(provider.id, 'interested')}
                    disabled={profileSaving}
                  >
                    <Text style={[
                      styles.providerChoiceText,
                      providersInterested.includes(provider.id) && styles.providerChoiceTextActive,
                    ]}>Later</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ))}
            <Text style={styles.profilePrivacyNote}>
              This only saves your selections. Provider passwords and payment card details are not stored in Concierge.
            </Text>
            <TouchableOpacity
              style={[styles.submitBtn, profileSaving && { opacity: 0.6 }]}
              onPress={saveProfile}
              disabled={profileSaving}
            >
              <Text style={styles.submitText}>{profileSaving ? 'Saving...' : 'Save Profile'}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.switchAuthBtn}
              onPress={() => {
                profilePromptedUser.current = session?.user?.id;
                setProfileModalVisible(false);
              }}
              disabled={profileSaving}
            >
              <Text style={styles.switchAuthText}>Do this later</Text>
            </TouchableOpacity>
          </ScrollView>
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
      importance: Notifications.AndroidImportance.MAX,
    });
  }
  try {
    const tokenData = await Notifications.getExpoPushTokenAsync();
    return tokenData.data;
  } catch (e) {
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
  authDivider: { color: '#64748B', textAlign: 'center', fontSize: 13, marginTop: 4, marginBottom: 12 },
  socialAuthRow: { flexDirection: 'row', gap: 10 },
  socialAuthBtn: {
    flex: 1,
    minHeight: 46,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 8,
    backgroundColor: '#FFF',
  },
  socialAuthText: { color: '#0F172A', fontSize: 14, fontWeight: '700' },
  profileBtn: { backgroundColor: '#DBEAFE', paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8 },
  profileBtnText: { color: '#1D4ED8', fontSize: 11, fontWeight: '700' },
  profileEditLink: { alignSelf: 'flex-start', marginTop: -4, marginBottom: 10 },
  profileEditText: { fontSize: 13, color: '#2563EB', fontWeight: '600' },
  profileModalBackdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
  },
  profileModal: {
    backgroundColor: '#FFF',
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    padding: 20,
    paddingBottom: 32,
  },
  profileModalTitle: { fontSize: 21, fontWeight: '800', color: '#0F172A', marginBottom: 8 },
  profileModalDescription: { color: '#475569', fontSize: 13, lineHeight: 19, marginBottom: 12 },
  providerPreferenceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
    paddingVertical: 9,
  },
  providerMeta: { flex: 1 },
  providerName: { color: '#0F172A', fontSize: 14, fontWeight: '700' },
  providerCategory: { color: '#64748B', fontSize: 12, marginTop: 2 },
  providerChoiceRow: { flexDirection: 'row', gap: 6 },
  providerChoice: {
    minWidth: 56,
    paddingVertical: 7,
    paddingHorizontal: 8,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 6,
  },
  providerChoiceActive: { backgroundColor: '#0F172A', borderColor: '#0F172A' },
  providerChoiceText: { color: '#334155', fontSize: 12, fontWeight: '600' },
  providerChoiceTextActive: { color: '#FFF' },
  profilePrivacyNote: { color: '#64748B', fontSize: 12, lineHeight: 17, marginTop: 12 },
});