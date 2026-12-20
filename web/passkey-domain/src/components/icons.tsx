/** Small line icons, 24 by 24, drawn with currentColor. Decorative: always hidden from screen readers. */
import type { ReactNode } from "react";

const Icon = ({ children }: { children: ReactNode }) => (
  <svg className="icon" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    {children}
  </svg>
);

export const SendIcon = () => <Icon><path d="M5 12h14M13 6l6 6-6 6" /></Icon>;
export const AskIcon = () => <Icon><path d="M19 12H5M11 6l-6 6 6 6" /></Icon>;
export const MicIcon = () => <Icon><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></Icon>;
export const HiyveIcon = () => <Icon><path d="M12 3l4.5 2.6v5.2L12 13.4 7.5 10.8V5.6zM7.5 13.2L12 15.8v5.2l-4.5-2.6zM16.5 13.2l4.5 2.6v-1.1" /></Icon>;
export const KeyIcon = () => <Icon><path d="M12 11a4 4 0 1 0-4-4 4 4 0 0 0 4 4zM5 21c0-3.9 3.1-7 7-7s7 3.1 7 7" /></Icon>;
export const EyeIcon = () => <Icon><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></Icon>;
export const FingerprintIcon = () => <Icon><path d="M6 9a6 6 0 0 1 12 0M4 12a8 8 0 0 1 16 0v1M8 18c0-1.5.3-3 .6-4M12 21c-1-2-1-4.5-1-7a1 1 0 0 1 2 0c0 3 .4 5 1.4 6.6M16 19.5c.7-1.6 1-3.5 1-5.5a5 5 0 0 0-10 0" /></Icon>;
export const PlayIcon = () => <svg className="icon" viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true" focusable="false"><path d="M8 5v14l11-7z" /></svg>;
export const CheckIcon = () => <svg className="icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>;
export const BackIcon = () => <Icon><path d="M15 5l-7 7 7 7" /></Icon>;
export const GearIcon = () => <Icon><circle cx="12" cy="12" r="3" /><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6L7 7M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4" /></Icon>;
export const StopIcon = () => <svg className="icon" viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true" focusable="false"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>;
export const BackspaceIcon = () => <Icon><path d="M21 5H9l-6 7 6 7h12z" /><path d="M14 9l4 6M18 9l-4 6" /></Icon>;
