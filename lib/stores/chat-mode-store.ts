import { create } from 'zustand';
import logger from '@/lib/logger';
import { getSetting, setSetting } from '@/lib/database/services/setting-service';

const SETTING_KEY = 'chat_thinking';

/** The chat's Fast or Thinking choice, kept on this device. Fast (thinking off) by default. */
interface ChatModeState {
  thinking: boolean;
  hydrated: boolean;
  hydrate: () => Promise<void>;
  setThinking: (value: boolean) => void;
}

export const useChatModeStore = create<ChatModeState>()((set) => ({
  thinking: false,
  hydrated: false,

  hydrate: async () => {
    try {
      const raw = await getSetting(SETTING_KEY);
      set({ thinking: raw === '1', hydrated: true });
    } catch (err) {
      logger.captureException(err, { tags: { store: 'chat-mode-store' } });
      set({ hydrated: true });
    }
  },

  setThinking: (value) => {
    set({ thinking: value });
    setSetting(SETTING_KEY, value ? '1' : '0').catch((err) =>
      logger.captureException(err, { tags: { store: 'chat-mode-store' } }),
    );
  },
}));
