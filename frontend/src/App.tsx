import { Suspense, lazy } from 'preact/compat';
import { useEffect, useState } from 'preact/hooks';
import { authMode, authStatus, bootAuth, mustChangePassword } from './core/auth/store';
import { autoLiveOnOpen, initPwa } from './core/pwa/store';
import { currentPath, matchRoute, navigate } from './core/router';
import { appState, startLiveServices, stateError, stateLoading, stopLiveServices } from './core/state/store';
import { AppShell } from './shell/AppShell';
import { GlobalStateView } from './shell/GlobalStates';

const AuthSection = lazy(() => import('@/sections/auth'));
const FirstAccessGate = lazy(() => import('@/sections/auth/FirstAccessGate'));

function isFirstAccessPreviewRequested(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('__state') === 'first_access';
}

export function App() {
  useEffect(() => {
    initPwa();
    void bootAuth();
  }, []);

  const status = authStatus.value;
  const mustChange = mustChangePassword.value;
  const previewFirstAccess = authMode.value === 'demo' && isFirstAccessPreviewRequested();
  const [firstAccessHold, setFirstAccessHold] = useState(
    () => mustChangePassword.value || (authMode.value === 'demo' && isFirstAccessPreviewRequested()),
  );

  useEffect(() => {
    if (mustChange || previewFirstAccess) {
      setFirstAccessHold(true);
    }
  }, [mustChange, previewFirstAccess]);

  useEffect(() => {
    if (status === 'unauthenticated' || status === 'expired') {
      setFirstAccessHold(false);
    }
  }, [status]);

  const showFirstAccess =
    (status === 'authenticated' || status === 'no_role') && (mustChange || firstAccessHold);

  useEffect(() => {
    if (status === 'authenticated' && !showFirstAccess) {
      void startLiveServices(autoLiveOnOpen.value);
      return () => stopLiveServices();
    }
    stopLiveServices();
    return undefined;
  }, [status, showFirstAccess]);

  if (status === 'booting') {
    return <GlobalStateView mode="booting" />;
  }

  if (status === 'expired') {
    return <GlobalStateView mode="expired" />;
  }

  if (status === 'unauthenticated') {
    return (
      <Suspense fallback={<GlobalStateView mode="booting" />}>
        <AuthSection />
      </Suspense>
    );
  }

  if (showFirstAccess) {
    return (
      <Suspense fallback={<GlobalStateView mode="booting" />}>
        <FirstAccessGate
          hasRole={status === 'authenticated'}
          simulated={!mustChange && previewFirstAccess}
          onContinue={(openTotp) => {
            setFirstAccessHold(false);
            if (openTotp && status === 'authenticated') {
              navigate('/accesso');
            }
          }}
        />
      </Suspense>
    );
  }

  if (status === 'no_role') {
    return <GlobalStateView mode="no_role" />;
  }

  if (!appState.value && !stateLoading.value && stateError.value) {
    return (
      <AppShell>
        <GlobalStateView mode="unreachable" />
      </AppShell>
    );
  }

  const route = matchRoute(currentPath.value);
  const ActiveSection = route.component;

  return (
    <AppShell>
      <Suspense fallback={<GlobalStateView mode="booting" />}>
        <ActiveSection />
      </Suspense>
    </AppShell>
  );
}
