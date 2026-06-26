// =============================================================================
// Warraa — Root Navigation (role-based module switcher)
// =============================================================================

import React, { useEffect, useState } from 'react';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { Text, View, ActivityIndicator } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { jwtDecode } from 'jwt-decode';

// Screens
import CustomerOrderScreen      from './modules/customer/screens/OrderScreen';
import DriverDashboardScreen    from './modules/provider/screens/DriverDashboardScreen';
import AdminDashboardScreen     from './modules/admin/screens/AdminDashboardScreen';
import LoginScreen              from './modules/auth/screens/LoginScreen';

type UserRole = 'customer' | 'provider' | 'admin';

const Stack = createNativeStackNavigator();
const Tab   = createBottomTabNavigator();

// ─── Customer tab navigator ───────────────────────────────────────────────────

function CustomerNavigator(): React.JSX.Element {
  return (
    <Tab.Navigator
      screenOptions={{ headerShown: false, tabBarActiveTintColor: '#1E40AF' }}
    >
      <Tab.Screen
        name="Order"
        component={CustomerOrderScreen}
        options={{ tabBarLabel: 'Order Water', tabBarIcon: () => <Text>💧</Text> }}
      />
    </Tab.Navigator>
  );
}

// ─── Provider tab navigator ───────────────────────────────────────────────────

function ProviderNavigator(): React.JSX.Element {
  return (
    <Tab.Navigator
      screenOptions={{ headerShown: false, tabBarActiveTintColor: '#7C3AED' }}
    >
      <Tab.Screen
        name="Jobs"
        component={DriverDashboardScreen}
        options={{ tabBarLabel: 'My Jobs', tabBarIcon: () => <Text>🚛</Text> }}
      />
    </Tab.Navigator>
  );
}

// ─── Admin tab navigator ──────────────────────────────────────────────────────

function AdminNavigator(): React.JSX.Element {
  return (
    <Tab.Navigator
      screenOptions={{ headerShown: false, tabBarActiveTintColor: '#4F46E5' }}
    >
      <Tab.Screen
        name="Dashboard"
        component={AdminDashboardScreen}
        options={{ tabBarLabel: 'Operations', tabBarIcon: () => <Text>📊</Text> }}
      />
    </Tab.Navigator>
  );
}

// =============================================================================
// ROOT
// =============================================================================

export default function RootNavigation(): React.JSX.Element {
  const [role, setRole]       = useState<UserRole | null>(null);
  const [ready, setReady]     = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const token = await AsyncStorage.getItem('warraa_token');
        if (token) {
          const decoded = jwtDecode<{ role: UserRole }>(token);
          setRole(decoded.role);
        }
      } catch {
        // token invalid — stay on login
      } finally {
        setReady(true);
      }
    })();
  }, []);

  if (!ready) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
        <ActivityIndicator size="large" color="#1E40AF" />
      </View>
    );
  }

  return (
    <NavigationContainer>
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        {!role ? (
          <Stack.Screen name="Login">
            {(props) => (
              <LoginScreen
                {...props}
                onLogin={(newRole: UserRole) => setRole(newRole)}
              />
            )}
          </Stack.Screen>
        ) : role === 'customer' ? (
          <Stack.Screen name="CustomerApp" component={CustomerNavigator} />
        ) : role === 'provider' ? (
          <Stack.Screen name="ProviderApp" component={ProviderNavigator} />
        ) : (
          <Stack.Screen name="AdminApp" component={AdminNavigator} />
        )}
      </Stack.Navigator>
    </NavigationContainer>
  );
}
