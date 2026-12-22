import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Linking,
  Platform,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import type { SupabaseClient } from '@supabase/supabase-js';

type Props = {
  client: SupabaseClient;
};

function getAuthParams(url: string): URLSearchParams {
  const [urlWithQuery, fragment = ''] = url.split('#', 2);
  const query = urlWithQuery.split('?').slice(1).join('?');
  const params = new URLSearchParams(query);
  new URLSearchParams(fragment).forEach((value, key) => params.set(key, value));
  return params;
}

export default function AuthScreen({ client }: Props) {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const handledCodes = useRef(new Set<string>());

  useEffect(() => {
    let active = true;

    const handleAuthUrl = async (url: string) => {
      if (!url.startsWith('conciergemvp://auth/callback')) return;

      try {
        const params = getAuthParams(url);
        const authError = params.get('error_description');
        if (authError) throw new Error(authError);

        const code = params.get('code');
        if (code && !handledCodes.current.has(code)) {
          handledCodes.current.add(code);
          const { error } = await client.auth.exchangeCodeForSession(code);
          if (error) {
            handledCodes.current.delete(code);
            throw error;
          }
          return;
        }

        const accessToken = params.get('access_token');
        const refreshToken = params.get('refresh_token');
        if (accessToken && refreshToken) {
          const { error } = await client.auth.setSession({
            access_token: accessToken,
            refresh_token: refreshToken,
          });
          if (error) throw error;
        }
      } catch (error) {
        if (active) {
          Alert.alert(
            'Sign-in Link Error',
            error instanceof Error ? error.message : 'The sign-in link could not be completed.'
          );
        }
      }
    };

    Linking.getInitialURL()
      .then((url) => {
        if (active && url) void handleAuthUrl(url);
      })
      .catch((error: unknown) => {
        if (active) {
          Alert.alert(
            'Sign-in Link Error',
            error instanceof Error ? error.message : 'Could not open the sign-in link.'
          );
        }
      });

    const subscription = Linking.addEventListener('url', ({ url }) => {
      void handleAuthUrl(url);
    });

    return () => {
      active = false;
      subscription.remove();
    };
  }, [client]);

  const handleSubmit = async () => {
    const normalizedEmail = email.trim();
    if (!normalizedEmail || !password) {
      Alert.alert('Missing Credentials', 'Enter both your email and password.');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'signup') {
        const { data, error } = await client.auth.signUp({
          email: normalizedEmail,
          password,
          options: { emailRedirectTo: 'conciergemvp://auth/callback' },
        });
        if (error) throw error;
        if (!data.session) {
          Alert.alert('Check Your Email', 'Confirm your signup email, then return here to sign in.');
          setMode('signin');
        }
      } else {
        const { error } = await client.auth.signInWithPassword({
          email: normalizedEmail,
          password,
        });
        if (error) throw error;
      }
    } catch (error) {
      Alert.alert(
        'Authentication Error',
        error instanceof Error ? error.message : 'Could not authenticate your account.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <KeyboardAvoidingView
        style={styles.keyboard}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={styles.card}>
            <Text style={styles.title}>Concierge AI</Text>
            <Text style={styles.subtitle}>
              {mode === 'signin' ? 'Sign in to manage your bookings.' : 'Create your account to get started.'}
            </Text>

            <Text style={styles.label}>Email</Text>
            <TextInput
              style={styles.input}
              value={email}
              onChangeText={setEmail}
              placeholder="you@example.com"
              keyboardType="email-address"
              autoCapitalize="none"
              autoComplete="email"
              textContentType="emailAddress"
              editable={!submitting}
            />

            <Text style={styles.label}>Password</Text>
            <TextInput
              style={styles.input}
              value={password}
              onChangeText={setPassword}
              placeholder="Password"
              secureTextEntry
              autoCapitalize="none"
              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
              textContentType={mode === 'signin' ? 'password' : 'newPassword'}
              editable={!submitting}
              onSubmitEditing={handleSubmit}
              returnKeyType="go"
            />

            <TouchableOpacity
              style={[styles.submitButton, submitting && styles.disabledButton]}
              onPress={handleSubmit}
              disabled={submitting}
            >
              {submitting ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <Text style={styles.submitText}>
                  {mode === 'signin' ? 'Sign In' : 'Create Account'}
                </Text>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              onPress={() => setMode(mode === 'signin' ? 'signup' : 'signin')}
              disabled={submitting}
              style={styles.switchButton}
            >
              <Text style={styles.switchText}>
                {mode === 'signin'
                  ? "Don't have an account? Sign Up"
                  : 'Already have an account? Sign In'}
              </Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F9FAFB' },
  keyboard: { flex: 1 },
  content: { flexGrow: 1, justifyContent: 'center', padding: 24 },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 24,
    shadowColor: '#111827',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 12,
    elevation: 3,
  },
  title: { color: '#111827', fontSize: 28, fontWeight: '700', marginBottom: 8 },
  subtitle: { color: '#6B7280', fontSize: 15, marginBottom: 24 },
  label: { color: '#374151', fontSize: 14, fontWeight: '600', marginBottom: 6 },
  input: {
    backgroundColor: '#FFFFFF',
    borderColor: '#D1D5DB',
    borderRadius: 8,
    borderWidth: 1,
    color: '#111827',
    fontSize: 16,
    marginBottom: 16,
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  submitButton: {
    alignItems: 'center',
    backgroundColor: '#208AEF',
    borderRadius: 8,
    justifyContent: 'center',
    marginTop: 8,
    minHeight: 48,
  },
  disabledButton: { opacity: 0.6 },
  submitText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
  switchButton: { alignItems: 'center', marginTop: 20, padding: 8 },
  switchText: { color: '#1D4ED8', fontSize: 14, fontWeight: '600' },
});
