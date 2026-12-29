import { createContext, useContext } from 'react';
import type { NativeGesture } from 'react-native-gesture-handler';
import type { SharedValue } from 'react-native-reanimated';

type SheetContext = {
  close: (how?: 'down' | 'done') => void;
  escape: () => void;
  canAct: () => boolean;
  scroll?: { native: NativeGesture; y: SharedValue<number> };
};

// Press also serves the page outside sheets.
export const SheetContext = createContext<SheetContext>({ close: () => {}, escape: () => {}, canAct: () => true });
export const useSheet = () => useContext(SheetContext);
