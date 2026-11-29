import { registerPlugin } from "@capacitor/core";

type MediaDockDisplayPlugin = {
  setImmersiveMode(options: { enabled: boolean }): Promise<void>;
  setOrientationLock(options: { locked: boolean }): Promise<void>;
};

const NativeDisplay =
  registerPlugin<MediaDockDisplayPlugin>("MediaDockDisplay");

export function setNativeImmersiveMode(enabled: boolean) {
  return NativeDisplay.setImmersiveMode({ enabled });
}

export function setNativeOrientationLock(locked: boolean) {
  return NativeDisplay.setOrientationLock({ locked });
}
