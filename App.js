import React, { useEffect } from 'react';
import { View, Text, ScrollView, TouchableOpacity } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthProvider } from './src/hooks/useAuth';
import RootNavigator from './src/navigation/RootNavigator';
import { ensureOperationalReminders } from './src/lib/reminders';

class ErrorBoundary extends React.Component {
  state = { error: null };
  componentDidMount() {
    if (global.__FATAL_ERROR__) this.setState({ error: global.__FATAL_ERROR__ });
    global.__SHOW_FATAL__ = text => this.setState({ error: text });
  }
  componentWillUnmount() {
    global.__SHOW_FATAL__ = null;
  }
  componentDidCatch(error) {
    this.setState({ error: error.toString() + '\n\n' + (error.stack || '') });
  }
  render() {
    if (this.state.error) {
      return (
        <View style={{ flex: 1, padding: 20, backgroundColor: '#fff' }}>
          <Text style={{ fontSize: 16, fontWeight: 'bold', color: 'red', marginTop: 60 }}>App Error:</Text>
          <TouchableOpacity
            onPress={() => { global.__FATAL_ERROR__ = null; this.setState({ error: null }); }}
            style={{ marginTop: 12, backgroundColor: '#C62828', padding: 12, borderRadius: 10, alignItems: 'center' }}
          >
            <Text style={{ color: '#fff', fontWeight: 'bold' }}>Try again</Text>
          </TouchableOpacity>
          <Text style={{ fontSize: 12, color: '#666', marginTop: 10 }}>Please take a screenshot of this screen and send it to the owner.</Text>
          <ScrollView>
            <Text style={{ fontSize: 11, marginTop: 10, color: '#333', fontFamily: 'monospace' }}>
              {this.state.error}
            </Text>
          </ScrollView>
        </View>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  useEffect(() => { ensureOperationalReminders().catch(() => {}); }, []);
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <ErrorBoundary>
          <AuthProvider>
            <RootNavigator />
          </AuthProvider>
        </ErrorBoundary>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
