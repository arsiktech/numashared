// Reading the clipboard, on iPhone and iPad only. iOS asks the person for permission on each read,
// so call readClipboard only from a tap.
import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';

/**
 * False in builds made before expo-clipboard was added. JavaScript updates reach those builds too
 * (they share a runtime version), and importing the package there would throw.
 */
export const canReadClipboard = Platform.OS === 'ios' && requireOptionalNativeModule('ExpoClipboard') !== null;

export async function readClipboard(): Promise<string> {
  const { getStringAsync } = await import('expo-clipboard');
  return getStringAsync();
}
