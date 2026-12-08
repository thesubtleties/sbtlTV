import type { ChannelSortOrder } from '@sbtltv/core';
import { useState, useEffect, useCallback, useRef } from 'react';
import type { Source } from '../types/electron';
import { useUIStore, useSettingsLoaded } from '../stores/uiStore';
import { SettingsSidebar, type SettingsTabId } from './settings/SettingsSidebar';
import { SourcesTab } from './settings/SourcesTab';
import { PriorityTab } from './settings/PriorityTab';
import { TmdbTab } from './settings/TmdbTab';
import { DataRefreshTab } from './settings/DataRefreshTab';
import { EpgTab } from './settings/ChannelsTab';
import { MoviesTab } from './settings/MoviesTab';
import { SeriesTab } from './settings/SeriesTab';
import { PosterDbTab } from './settings/PosterDbTab';
import { SecurityTab } from './settings/SecurityTab';
import { PrivacyTab } from './settings/PrivacyTab';
import { BackupTransferTab, type LastExport } from './settings/BackupTransferTab';
import { useToastStore } from '../stores/toastStore';
import { debugLog } from '../utils/debugLog';
import { VideoPlayerTab } from './settings/VideoPlayerTab';
import { DebugTab } from './settings/DebugTab';
import { AboutTab } from './settings/AboutTab';
import { AppearanceTab } from './settings/AppearanceTab';
import { SubtitlesTab } from './settings/SubtitlesTab';
import { LivePlaybackTab } from './settings/LivePlaybackTab';
import './Settings.css';

interface SettingsProps {
  onClose: () => void;
  /** Open on this tab (e.g. the rewind tip opens Live playback) */
  initialTab?: SettingsTabId;
  /** Open Sync & transfer with the code already showing (Receive a setup on the empty Live TV screen) */
  initialReceive?: boolean;
  /** Open Sync & transfer with Add a computer open (What's new) */
  initialAdd?: boolean;
  /** Settings › About › What's new */
  onShowWhatsNew?: () => void;
  /** Bumped to go to initialTab (and initialAdd) while Settings is already open, keeping what it holds (an export's passphrase) */
  openRequest?: number;
}

export function Settings({ onClose, initialTab, initialReceive, initialAdd, onShowWhatsNew, openRequest }: SettingsProps) {
  // The last setup export's passphrase: kept while Settings is open, gone when it closes.
  const [lastExport, setLastExport] = useState<LastExport | null>(null);
  // Receive a setup (empty Live TV screen): the code opens once, not on every return to the tab
  const [receivePending, setReceivePending] = useState(!!initialReceive && initialTab === 'backup');
  const receiveUsed = useCallback(() => setReceivePending(false), []);
  const [addPending, setAddPending] = useState(!!initialAdd && initialTab === 'backup');
  const addUsed = useCallback(() => setAddPending(false), []);
  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab ?? 'sources');
  // Asked to show a tab while open (What's new over an open Settings): go there without starting over
  const lastRequest = useRef(openRequest);
  useEffect(() => {
    if (openRequest === lastRequest.current) return;
    lastRequest.current = openRequest;
    if (initialTab) setActiveTab(initialTab);
    setReceivePending(false);
    setAddPending(!!initialAdd && initialTab === 'backup');
  }, [openRequest, initialTab, initialAdd]);
  const contentRef = useRef<HTMLDivElement>(null);
  // Each tab starts at the top, not wherever the previous tab was scrolled to
  useEffect(() => { contentRef.current?.scrollTo({ top: 0 }); }, [activeTab]);
  const [sources, setSources] = useState<Source[]>([]);
  const [isEncryptionAvailable, setIsEncryptionAvailable] = useState(true);

  // TMDB API key state
  const [tmdbApiKey, setTmdbApiKey] = useState('');
  const [tmdbKeyValid, setTmdbKeyValid] = useState<boolean | null>(null);

  // Refresh settings state
  const [vodRefreshHours, setVodRefreshHours] = useState(24);
  const [epgRefreshHours, setEpgRefreshHours] = useState(6);

  // Genre settings state
  const [movieGenresEnabled, setMovieGenresEnabled] = useState<number[] | undefined>(undefined);
  const [seriesGenresEnabled, setSeriesGenresEnabled] = useState<number[] | undefined>(undefined);

  // PosterDB state
  const [posterDbApiKey, setPosterDbApiKey] = useState('');
  const [posterDbKeyValid, setPosterDbKeyValid] = useState<boolean | null>(null);
  const [rpdbBackdropsEnabled, setRpdbBackdropsEnabled] = useState(false);

  // SubDL state
  const [subdlApiKey, setSubdlApiKey] = useState('');
  const [subdlKeyValid, setSubdlKeyValid] = useState<boolean | null>(null);

  // Security state
  const [allowLanSources, setAllowLanSources] = useState(false);
  const [linuxPlayerMode, setLinuxPlayerMode] = useState<'native' | 'compatibility'>('native');
  const [linuxPerformanceMode, setLinuxPerformanceMode] = useState(false);

  // Debug state
  const [debugLoggingEnabled, setDebugLoggingEnabled] = useState(false);

  // Auto-update state (default ON)
  const [autoUpdateEnabled, setAutoUpdateEnabled] = useState(true);

  // Channel display state
  const [channelSortOrder, setChannelSortOrder] = useState<ChannelSortOrder>('alphabetical');
  const [categorySortOrder, setCategorySortOrder] = useState<'alphabetical' | 'provider'>('alphabetical');

  // Guide appearance state
  const [categoryBarWidth, setCategoryBarWidth] = useState(160);
  const [channelColumnWidth, setChannelColumnWidth] = useState(300);
  const [guideOpacity, setGuideOpacity] = useState(0.95);

  // Sports matchup state
  const [sportsMatchupEnabled, setSportsMatchupEnabled] = useState(false);
  const [guideMorphEnabled, setGuideMorphEnabled] = useState(true);
  const [guideSearchHideAdult, setGuideSearchHideAdult] = useState(false);
  const [autoplayNextEpisode, setAutoplayNextEpisode] = useState(true);

  // Loading state for settings
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const storeSettingsLoaded = useSettingsLoaded();

  // Load sources and check encryption on mount
  useEffect(() => {
    loadSources();
    checkEncryption();
    loadSettings();
  }, []);

  async function loadSources() {
    // window.storage is the Electron IPC bridge - if missing, app is broken
    if (!window.storage) {
      console.error('[Settings] window.storage unavailable - Electron IPC bridge missing');
      return;
    }
    try {
      const result = await window.storage.getSources();
      if (result.error) throw new Error(result.error);
      if (result.data) setSources(result.data);
    } catch (err) {
      debugLog(`Loading sources failed: ${err instanceof Error ? err.message : String(err)}`, 'settings');
      useToastStore.getState().addToast({ kind: 'error', title: 'Could not load sources', message: 'Saved sources could not be read. Details are in the debug log.', duration: 8000 });
    }
  }

  async function checkEncryption() {
    if (!window.storage) {
      console.error('[Settings] window.storage unavailable - Electron IPC bridge missing');
      return;
    }
    const result = await window.storage.isEncryptionAvailable();
    if (result.data !== undefined) {
      setIsEncryptionAvailable(result.data);
    }
  }

  function loadSettings() {
    // Read from Zustand (hydrated at startup in App.tsx) — no IPC call
    const s = useUIStore.getState().settings;

    // Load TMDB API key
    const key = s.tmdbApiKey || '';
    setTmdbApiKey(key);
    if (key) {
      setTmdbKeyValid(true); // Assume valid if previously saved
    }

    // Load refresh settings
    setVodRefreshHours(s.vodRefreshHours ?? 24);
    setEpgRefreshHours(s.epgRefreshHours ?? 6);

    // Load genre settings
    setMovieGenresEnabled(s.movieGenresEnabled);
    setSeriesGenresEnabled(s.seriesGenresEnabled);

    // Load PosterDB key
    const rpdbKey = s.posterDbApiKey || '';
    setPosterDbApiKey(rpdbKey);
    if (rpdbKey) {
      setPosterDbKeyValid(true); // Assume valid if previously saved
    }
    setRpdbBackdropsEnabled(s.rpdbBackdropsEnabled ?? false);

    // Load SubDL key
    const subdlKey = s.subdlApiKey || '';
    setSubdlApiKey(subdlKey);
    if (subdlKey) setSubdlKeyValid(true); // Assume valid if previously saved

    // Load security settings
    setAllowLanSources(s.allowLanSources ?? false);
    setLinuxPlayerMode(s.linuxPlayerMode ?? 'native');
    setLinuxPerformanceMode(s.linuxPerformanceMode === true);

    // Load debug settings
    setDebugLoggingEnabled(s.debugLoggingEnabled ?? false);

    // Load channel display settings
    setChannelSortOrder(s.channelSortOrder ?? 'alphabetical');
    setCategorySortOrder(s.categorySortOrder ?? 'alphabetical');

    // Load auto-update setting (default ON)
    setAutoUpdateEnabled(s.autoUpdateEnabled ?? true);

    // Load guide appearance settings
    setCategoryBarWidth(s.categoryBarWidth ?? 160);
    setChannelColumnWidth(s.channelColumnWidth ?? 300);
    setGuideOpacity(s.guideOpacity ?? 0.95);

    // Load sports matchup setting (default off: the logos load from ESPN)
    setSportsMatchupEnabled(s.sportsMatchupEnabled ?? false);
    setGuideMorphEnabled(s.guideMorphEnabled ?? true);
    setGuideSearchHideAdult(s.guideSearchHideAdult ?? false);
    setAutoplayNextEpisode(s.autoplayNextEpisode ?? true);

    setSettingsLoaded(true);
  }

  // Check if any Xtream source exists (for showing Movies/Series tabs)
  const hasXtreamSource = sources.some(s => s.type === 'xtream');

  // Reset to sources tab if current tab becomes hidden
  useEffect(() => {
    if ((activeTab === 'movies' || activeTab === 'series') && !hasXtreamSource) {
      setActiveTab('sources');
    }
    if (activeTab === 'priority' && sources.length <= 1) {
      setActiveTab('sources');
    }
  }, [hasXtreamSource, activeTab, sources.length]);

  // Memoized callbacks for genre changes
  const handleMovieGenresChange = useCallback((genres: number[]) => {
    setMovieGenresEnabled(genres);
  }, []);

  const handleSeriesGenresChange = useCallback((genres: number[]) => {
    setSeriesGenresEnabled(genres);
  }, []);

  function renderTabContent() {
    switch (activeTab) {
      case 'sources':
        return (
          <SourcesTab
            sources={sources}
            isEncryptionAvailable={isEncryptionAvailable}
            onSourcesChange={loadSources}
          />
        );
      case 'priority':
        return (
          <PriorityTab sources={sources} />
        );
      case 'tmdb':
        return (
          <TmdbTab
            tmdbApiKey={tmdbApiKey}
            tmdbKeyValid={tmdbKeyValid}
            onApiKeyChange={setTmdbApiKey}
            onApiKeyValidChange={setTmdbKeyValid}
          />
        );
      case 'refresh':
        return (
          <DataRefreshTab
            vodRefreshHours={vodRefreshHours}
            epgRefreshHours={epgRefreshHours}
            onVodRefreshChange={setVodRefreshHours}
            onEpgRefreshChange={setEpgRefreshHours}
          />
        );
      case 'channels':
        return (
          <EpgTab
            channelSortOrder={channelSortOrder}
            onChannelSortOrderChange={setChannelSortOrder}
            categorySortOrder={categorySortOrder}
            onCategorySortOrderChange={setCategorySortOrder}
            categoryBarWidth={categoryBarWidth}
            channelColumnWidth={channelColumnWidth}
            guideOpacity={guideOpacity}
            onCategoryBarWidthChange={setCategoryBarWidth}
            onChannelColumnWidthChange={setChannelColumnWidth}
            onGuideOpacityChange={setGuideOpacity}
            sportsMatchupEnabled={sportsMatchupEnabled}
            onSportsMatchupChange={setSportsMatchupEnabled}
            guideMorphEnabled={guideMorphEnabled}
            onGuideMorphChange={setGuideMorphEnabled}
            guideSearchHideAdult={guideSearchHideAdult}
            onGuideSearchHideAdultChange={setGuideSearchHideAdult}
          />
        );
      case 'movies':
        return (
          <MoviesTab
            tmdbApiKey={tmdbApiKey || null}
            enabledGenres={movieGenresEnabled}
            onEnabledGenresChange={handleMovieGenresChange}
            settingsLoaded={settingsLoaded}
          />
        );
      case 'series':
        return (
          <SeriesTab
            tmdbApiKey={tmdbApiKey || null}
            enabledGenres={seriesGenresEnabled}
            onEnabledGenresChange={handleSeriesGenresChange}
            settingsLoaded={settingsLoaded}
            autoplayNextEpisode={autoplayNextEpisode}
            onAutoplayNextEpisodeChange={setAutoplayNextEpisode}
          />
        );
      case 'posterdb':
        return (
          <PosterDbTab
            apiKey={posterDbApiKey}
            apiKeyValid={posterDbKeyValid}
            onApiKeyChange={setPosterDbApiKey}
            onApiKeyValidChange={setPosterDbKeyValid}
            backdropsEnabled={rpdbBackdropsEnabled}
            onBackdropsEnabledChange={setRpdbBackdropsEnabled}
          />
        );
      case 'security':
        return (
          <SecurityTab
            allowLanSources={allowLanSources}
            onAllowLanSourcesChange={setAllowLanSources}
          />
        );
      case 'backup':
        return <BackupTransferTab lastExport={lastExport} onExported={setLastExport} autoReceive={receivePending} onAutoReceiveUsed={receiveUsed} autoAdd={addPending} onAutoAddUsed={addUsed} />;
      case 'privacy':
        return (
          <PrivacyTab
            tmdbKeySet={tmdbApiKey.trim().length > 0}
            posterDbKeySet={posterDbApiKey.trim().length > 0}
            subdlKeySet={subdlApiKey.trim().length > 0}
            teamLogosEnabled={sportsMatchupEnabled}
            autoUpdateEnabled={autoUpdateEnabled}
            debugLoggingEnabled={debugLoggingEnabled}
          />
        );
      case 'appearance':
        return <AppearanceTab />;
      case 'subtitles':
        return (
          <SubtitlesTab
            subdlApiKey={subdlApiKey}
            subdlKeyValid={subdlKeyValid}
            onSubdlKeyChange={setSubdlApiKey}
            onSubdlKeyValidChange={setSubdlKeyValid}
          />
        );
      case 'liveplayback':
        return <LivePlaybackTab />;
      case 'player':
        return (
          <VideoPlayerTab
            linuxPlayerMode={linuxPlayerMode}
            onLinuxPlayerModeChange={setLinuxPlayerMode}
            linuxPerformanceMode={linuxPerformanceMode}
            onLinuxPerformanceModeChange={setLinuxPerformanceMode}
          />
        );
      case 'debug':
        return (
          <DebugTab
            debugLoggingEnabled={debugLoggingEnabled}
            onDebugLoggingChange={setDebugLoggingEnabled}
          />
        );
      case 'about':
        return (
          <AboutTab
            autoUpdateEnabled={autoUpdateEnabled}
            onAutoUpdateChange={setAutoUpdateEnabled}
            onShowWhatsNew={onShowWhatsNew}
          />
        );
      default:
        return null;
    }
  }

  return (
    <div className="settings-overlay">
      <div className="settings-panel settings-panel--sidebar">
        <div className="settings-header">
          <h2>Settings</h2>
          <span className="settings-header__hint">Saved as you go · Esc closes</span>
          <button className="close-btn" onClick={onClose} aria-label="Close settings">✕</button>
        </div>

        {/* Encryption Warning */}
        {!isEncryptionAvailable && (
          <div className="encryption-warning">
            <span className="warning-icon">Warning:</span>
            <span>
              Secure storage unavailable. Credentials will be stored without encryption.
              <br />
              <small>Install a keyring (gnome-keyring, kwallet) for secure storage.</small>
            </span>
          </div>
        )}

        <div className="settings-body">
          {/* Sidebar Navigation */}
          <SettingsSidebar
            activeTab={activeTab}
            onTabChange={setActiveTab}
            hasXtreamSource={hasXtreamSource}
            hasMultipleSources={sources.length > 1}
          />

          {/* Tab Content */}
          <div className="settings-content" ref={contentRef}>
            {renderTabContent()}
          </div>
        </div>
      </div>
    </div>
  );
}
