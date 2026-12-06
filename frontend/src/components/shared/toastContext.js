import { createContext, useContext } from 'react';

export const ToastCtx = createContext(() => {});
// useToast() returns toast(message, type = 'success' | 'error' | 'info').
export const useToast = () => useContext(ToastCtx);
