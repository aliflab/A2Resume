import { useEffect, useState } from 'react';
import { Link } from 'react-router';

import { ACTIONS, useApp } from '../../context/AppContext.jsx';
import { PROVIDER_LABELS, SUPPORTED_PROVIDERS } from '../../services/aiService.js';
import { PROVIDER_IDS, getKeyPresence } from '../../services/apiKeyService.js';

/** localStorage can throw in private modes; an unreadable store means no keys. */
function safeKeyPresence() {
  try {
    return getKeyPresence();
  } catch {
    return {};
  }
}

/**
 * The provider the next AI call uses, shared by every page that makes one.
 *
 * Derived during render, not synced: the user's choice while it still has a
 * key, otherwise the first provider that does. A key removed in Settings can
 * therefore never leave a page pointing at a provider it cannot call.
 */
export function useProvider() {
  const { state, dispatch } = useApp();
  const [presence, setPresence] = useState(safeKeyPresence);

  // A key added or removed in another tab.
  useEffect(() => {
    const refresh = () => setPresence(safeKeyPresence());
    window.addEventListener('focus', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  const available = SUPPORTED_PROVIDERS.filter((id) => PROVIDER_IDS.includes(id) && presence[id]);
  const chosen = state.settings?.provider ?? state.sources?.provider;
  return {
    provider: available.includes(chosen) ? chosen : (available[0] ?? null),
    available,
    setProvider: (id) => dispatch({ type: ACTIONS.SET_SETTINGS, payload: { provider: id } }),
  };
}

/** The dropdown for `useProvider()`. Renders nothing with no key stored: each page says that in its own words. */
export default function ProviderPicker({ provider, available, setProvider, disabled = false }) {
  if (!provider) return null;
  return (
    <div className="provider-picker">
      <label htmlFor="provider" className="field-label">
        AI provider
      </label>
      <select id="provider" value={provider} onChange={(e) => setProvider(e.target.value)} disabled={disabled}>
        {available.map((id) => (
          <option key={id} value={id}>
            {PROVIDER_LABELS[id] ?? id}
          </option>
        ))}
      </select>
      <Link to="/settings">Manage providers</Link>
    </div>
  );
}
