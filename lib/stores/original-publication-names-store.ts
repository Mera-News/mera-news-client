// original-publication-names-store: the "Original publication names" switch. On,
// every publication is named as it names itself, whatever the app language. A
// device preference; publication-display-service follows it.

import { create } from 'zustand';
import { getSetting, setSetting } from '../database/services/setting-service';
import logger from '../logger';

const SETTING_KEY = 'original_publication_names';

interface OriginalPublicationNamesState {
  originalNames: boolean;
  hydrated: boolean;
  hydrate: () => Promise<void>;
  setOriginalNames: (value: boolean) => void;
}

export const useOriginalPublicationNamesStore = create<OriginalPublicationNamesState>()((set) => ({
  originalNames: false,
  hydrated: false,

  hydrate: async () => {
    try {
      const raw = await getSetting(SETTING_KEY);
      set({ originalNames: raw === '1', hydrated: true });
    } catch (err) {
      logger.captureException(err, { tags: { store: 'original-publication-names-store' } });
      set({ hydrated: true });
    }
  },

  setOriginalNames: (value) => {
    set({ originalNames: value });
    setSetting(SETTING_KEY, value ? '1' : '0').catch((err) =>
      logger.captureException(err, { tags: { store: 'original-publication-names-store' } }),
    );
  },
}));
