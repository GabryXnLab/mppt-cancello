import { HestiaError, hestiaUpdatePassword } from '@/core/api/hestia';
import { authToken, hestiaUser, loadHestiaUser } from '@/core/auth/store';

export const MIN_PASSWORD_LENGTH = 8;

/** `reauthentication_needed`: la policy chiede il `nonce` di `GET /reauthenticate`, non un nuovo accesso. */
export const REAUTH_NEEDED_MESSAGE =
  'Questo progetto Hestia vuole, per cambiare password, un codice di conferma inviato per email (riautenticazione), ' +
  'passaggio che l’app non gestisce ancora: uscire e rientrare non basta. Chiedi all’amministratore di Hestia di ' +
  'togliere questo requisito dal progetto o di cambiarti la password.';

export interface PasswordValidation {
  lengthOk: boolean;
  matchOk: boolean;
  mismatch: boolean;
  valid: boolean;
}

export function validateNewPassword(next: string, confirm: string): PasswordValidation {
  const lengthOk = next.length >= MIN_PASSWORD_LENGTH;
  const mismatch = confirm.length > 0 && next !== confirm;
  const matchOk = confirm.length > 0 && next === confirm;
  return {
    lengthOk,
    matchOk,
    mismatch,
    valid: lengthOk && next === confirm,
  };
}

/**
 * Traduce gli errori di Hestia (stile GoTrue, spesso in inglese) in messaggi italiani chiari.
 */
export function translatePasswordError(err: unknown): string {
  if (err instanceof HestiaError) {
    if (err.isCorsOrNetwork) {
      return 'Impossibile contattare Hestia: verifica la connessione di rete e riprova.';
    }
    if (err.code === 'weak_password') {
      return `Password troppo debole: usa almeno ${MIN_PASSWORD_LENGTH} caratteri con lettere e numeri.`;
    }
    if (err.code === 'same_password') {
      return 'La nuova password deve essere diversa da quella attuale.';
    }
    if (err.code === 'reauthentication_needed') return REAUTH_NEEDED_MESSAGE;
  }
  const msg = err instanceof Error ? err.message : 'Cambio password non riuscito.';
  if (/at least \d+ characters/i.test(msg)) {
    return `La password deve avere almeno ${MIN_PASSWORD_LENGTH} caratteri.`;
  }
  if (/different from the old/i.test(msg)) {
    return 'La nuova password è uguale a quella attuale.';
  }
  if (/pwned|leaked|breach|compromised/i.test(msg)) {
    return "Questa password compare in elenchi di password trapelate: scegline un'altra.";
  }
  if (/reauthentication/i.test(msg)) return REAUTH_NEEDED_MESSAGE;
  return msg;
}

/**
 * Invia la nuova password a Hestia e, se `clearTemporary` è vero, rimuove
 * `user_metadata.temporary_password` aggiornando subito lo store locale.
 */
export async function submitHestiaPasswordChange(
  nextPassword: string,
  clearTemporary: boolean,
): Promise<void> {
  const token = authToken.value;
  if (!token) {
    throw new Error('Sessione non valida: effettua di nuovo l’accesso.');
  }
  const updated = await hestiaUpdatePassword(token, nextPassword, clearTemporary);
  if (clearTemporary) {
    hestiaUser.value = {
      ...updated,
      user_metadata: {
        ...(updated.user_metadata || {}),
        temporary_password: null,
      },
    };
    loadHestiaUser();
  }
}
