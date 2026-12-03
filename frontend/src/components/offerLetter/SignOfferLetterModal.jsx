import { useState } from 'react';
import ModalOverlay from '../ModalOverlay';
import SignaturePad from './SignaturePad';
import { api } from '../../lib/api';

// System handwriting fonts (no download): Windows, macOS/iOS and Android each ship at least one.
const TYPED_STYLES = [
  { id: 'script', label: 'Script', font: '"Segoe Script", "Snell Roundhand", "Dancing Script", cursive' },
  { id: 'brush', label: 'Brush', font: '"Brush Script MT", "Lucida Handwriting", "Dancing Script", cursive' },
  { id: 'italic', label: 'Italic', font: 'italic "Georgia", "Times New Roman", serif' }
];

/** Render a typed name to a transparent PNG data URL. */
function typedSignaturePng(name, fontFamily) {
  const text = String(name ?? '').trim();
  if (!text) return null;
  const size = 56;
  const measure = document.createElement('canvas').getContext('2d');
  measure.font = `${size}px ${fontFamily}`;
  const width = Math.ceil(measure.measureText(text).width) + 32;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(120, width);
  canvas.height = size + 40;
  const ctx = canvas.getContext('2d');
  ctx.font = `${size}px ${fontFamily}`;
  ctx.fillStyle = '#0f2a6b';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 16, canvas.height / 2);
  return canvas.toDataURL('image/png');
}

export default function SignOfferLetterModal({ letter, mobile, employeeId, sessionToken, onClose, onSigned }) {
  const [method, setMethod] = useState('DRAWN');
  const [drawn, setDrawn] = useState(null);
  const [typedName, setTypedName] = useState(letter?.signer_name || '');
  const [typedStyle, setTypedStyle] = useState(TYPED_STYLES[0].id);
  const [consent, setConsent] = useState(false);
  const [otpSent, setOtpSent] = useState(false);
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  const styleFont = TYPED_STYLES.find((s) => s.id === typedStyle)?.font || TYPED_STYLES[0].font;
  const signaturePng = method === 'DRAWN' ? drawn : typedSignaturePng(typedName, styleFont);
  const ready = Boolean(signaturePng) && consent;

  // If the signature or consent is removed after the OTP went out, fall back to the first step.
  const otpStep = otpSent && ready;

  async function sendOtp() {
    setBusy(true);
    setError('');
    setInfo('');
    try {
      const res = await api.sendOfferLetterSignOtp({ mobile, employeeId, sessionToken });
      setOtpSent(true);
      setOtp('');
      setInfo(res?.message || `OTP sent to your mobile ending ${String(mobile).slice(-4)}.`);
    } catch (err) {
      setError(err.message || 'Could not send OTP');
    } finally {
      setBusy(false);
    }
  }

  async function confirmSign() {
    setBusy(true);
    setError('');
    try {
      const summary = await api.signOfferLetter({
        mobile,
        employeeId,
        sessionToken,
        otp,
        consent: true,
        signatureMethod: method,
        signaturePng
      });
      onSigned?.(summary);
    } catch (err) {
      setError(err.message || 'Could not sign the offer letter');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalOverlay onClose={busy ? null : onClose}>
      <div className="mx-auto flex max-h-[95vh] w-full max-w-3xl flex-col rounded-2xl bg-white shadow-lg">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <h3 className="font-semibold text-slate-900">Sign your offer letter</h3>
          <button type="button" onClick={onClose} disabled={busy} className="text-slate-500 hover:text-slate-700" aria-label="Close">
            ✕
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {letter?.url && (
            <iframe title="Offer letter" src={letter.url} className="h-[45vh] w-full rounded-lg border border-slate-200" />
          )}
          <a href={letter?.url} target="_blank" rel="noreferrer" className="mt-1 inline-block text-xs font-medium text-blue-700 hover:underline">
            Open the letter in a new tab
          </a>

          <div className="mt-4 inline-flex rounded-lg border border-slate-300 p-0.5 text-sm">
            {[
              ['DRAWN', 'Draw'],
              ['TYPED', 'Type']
            ].map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => {
                  // The pad remounts empty on switch; drop the old drawing so it can't be submitted unseen.
                  setMethod(value);
                  setDrawn(null);
                }}
                className={`rounded-md px-4 py-1.5 font-medium ${method === value ? 'bg-slate-900 text-white' : 'text-slate-700'}`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="mt-3">
            {method === 'DRAWN' ? (
              <SignaturePad onChange={setDrawn} />
            ) : (
              <div className="space-y-3">
                <input
                  type="text"
                  value={typedName}
                  onChange={(e) => setTypedName(e.target.value)}
                  maxLength={80}
                  placeholder="Type your full name"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <div className="grid gap-2 sm:grid-cols-3">
                  {TYPED_STYLES.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setTypedStyle(s.id)}
                      className={`truncate rounded-lg border px-3 py-3 text-left text-2xl text-[#0f2a6b] ${typedStyle === s.id ? 'border-slate-900 ring-2 ring-slate-900' : 'border-slate-300'}`}
                      style={{ font: `28px ${s.font}` }}
                      aria-label={`${s.label} style`}
                    >
                      {typedName.trim() || 'Your name'}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <label className="mt-4 flex items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5" />
            <span>I have read the offer letter and accept its terms and conditions.</span>
          </label>

          {info && <div className="mt-3 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-800">{info}</div>}
          {error && <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{error}</div>}

          {otpStep && (
            <div className="mt-3">
              <label className="text-sm font-medium text-slate-700" htmlFor="offer-sign-otp">
                Enter the 6-digit OTP
              </label>
              <input
                id="offer-sign-otp"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                className="mt-1 w-40 rounded-lg border border-slate-300 px-3 py-2 text-center text-lg tracking-widest"
              />
            </div>
          )}
        </div>

        <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200 px-5 py-3">
          {!otpStep ? (
            <button
              type="button"
              disabled={!ready || busy}
              onClick={sendOtp}
              className="rounded-lg bg-slate-900 px-5 py-2 text-sm font-semibold text-white disabled:opacity-50"
            >
              {busy ? 'Sending OTP…' : 'Send OTP & Sign'}
            </button>
          ) : (
            <>
              <button type="button" disabled={busy} onClick={sendOtp} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700">
                Resend OTP
              </button>
              <button
                type="button"
                disabled={!ready || otp.length !== 6 || busy}
                onClick={confirmSign}
                className="rounded-lg bg-emerald-600 px-5 py-2 text-sm font-semibold text-white disabled:opacity-50"
              >
                {busy ? 'Signing…' : 'Confirm & Sign'}
              </button>
            </>
          )}
        </div>
      </div>
    </ModalOverlay>
  );
}
