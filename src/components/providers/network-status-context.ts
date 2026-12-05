import { createContext, useContext } from "react";

export type NetworkStatus = {
  isOnline: boolean;
  backendReachable: boolean | null;
  backendWakeSecondsRemaining?: number | null;
  reportBackendReachable: (reachable: boolean) => void;
};

export const NetworkStatusContext = createContext<NetworkStatus>({
  isOnline: true,
  backendReachable: null,
  reportBackendReachable: () => {},
});

export function useNetworkStatus() {
  return useContext(NetworkStatusContext);
}
