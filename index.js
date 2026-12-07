import 'react-native-gesture-handler';
import { enableScreens } from 'react-native-screens';
import { registerRootComponent } from 'expo';

import App from './App';

if (global.ErrorUtils) {
  const prev = global.ErrorUtils.getGlobalHandler();
  global.ErrorUtils.setGlobalHandler((error, isFatal) => {
    const text = (error?.toString() || 'unknown') + '\n\n' + (error?.stack || '');
    global.__FATAL_ERROR__ = text;
    // Show the error on screen instead of closing the app, so the problem
    // can be seen (and screenshotted) and the user can try again.
    if (global.__SHOW_FATAL__) { global.__SHOW_FATAL__(text); return; }
    if (prev) prev(error, isFatal);
  });
}

enableScreens();
registerRootComponent(App);
