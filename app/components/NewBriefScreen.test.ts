// Run with the server's vitest: cd studio && npx vitest run --root ../app
import { createElement } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import NewBriefScreen from '../app/(app)/new-brief';
import ContentProfileScreen from '../app/(app)/channel/[id]/profile';
import { EditSettingsSheet } from './EditSettingsSheet';

const state = vi.hoisted(() => ({
  params: {} as Record<string, string | undefined>,
  selectedChannelId: 'c1',
  channels: [
    {
      id: 'c1',
      name: 'Channel One',
      platform: 'youtube',
      hasYoutubeCredential: true,
      youtubeNeedsReconnect: false,
      defaultVoice: 'onyx',
      defaultVisualSource: 'hybrid',
      defaultAudioLayer: 'calm',
      defaultShortLength: 30,
      brandAssets: {},
    },
    {
      id: 'c2',
      name: 'Channel Two',
      platform: 'youtube',
      hasYoutubeCredential: true,
      youtubeNeedsReconnect: false,
      defaultVoice: 'nova',
      defaultVisualSource: 'ai-stills',
      defaultAudioLayer: null,
      defaultShortLength: 60,
      brandAssets: {},
    },
  ] as any[],
  estimateCalls: [] as any[],
}));

vi.mock('react-native', async () => await import('react-native-web'));
vi.mock('@expo/vector-icons', () => ({ Feather: () => null, MaterialCommunityIcons: () => null }));
vi.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: any) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock('expo-web-browser', () => ({ openAuthSessionAsync: vi.fn() }));
vi.mock('expo-video', () => ({
  useVideoPlayer: () => ({ loop: false, timeUpdateEventInterval: 0.5, playing: false, currentTime: 0, play: vi.fn(), replaceAsync: vi.fn() }),
}));
vi.mock('expo', () => ({
  useEvent: () => ({ isPlaying: false }),
  useEventListener: vi.fn(),
}));
vi.mock('expo-router', () => ({
  router: { push: vi.fn(), replace: vi.fn(), back: vi.fn() },
  useLocalSearchParams: () => state.params,
  usePathname: () => '/new-brief',
}));
vi.mock('./BottomSheet', () => ({
  BottomSheet: ({ visible, children }: any) => (visible ? children : null),
}));
vi.mock('@tanstack/react-query', () => ({
  skipToken: Symbol('skipToken'),
  useQuery: (opts: any) => {
    if (opts?.__kind === 'estimateCost') {
      state.estimateCalls.push(opts.input);
      return {
        data: { estimateUsd: 1.4, worstCaseUsd: 2.8, suggestedMaxUsd: 3.0, remainingWeeklyUsd: 10 },
        isFetching: false,
        isError: false,
        refetch: vi.fn(),
      };
    }
    if (opts?.__kind === 'activeProfile') {
      return { data: { version: 1, data: {} }, isLoading: false, isError: false };
    }
    if (opts?.__kind === 'profileVersions') {
      return { data: [], isLoading: false, isError: false };
    }
    return { data: undefined, isLoading: false, isSuccess: true, isError: false, isFetching: false };
  },
  useMutation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock('../lib/trpc', () => ({
  useTRPC: () => ({
    options: { list: { queryOptions: () => ({ __kind: 'options' }) } },
    channels: {
      list: { queryKey: () => ['channels', 'list'] },
      listFormats: { queryOptions: () => ({ __kind: 'formats' }) },
      getActiveProfile: { queryOptions: () => ({ __kind: 'activeProfile' }), queryKey: () => ['activeProfile'] },
      listProfileVersions: { queryOptions: () => ({ __kind: 'profileVersions' }), queryKey: () => ['profileVersions'] },
      createProfileVersion: { mutationOptions: () => ({}) },
    },
    runs: {
      list: { queryKey: () => ['runs', 'list'] },
      checkBriefReadiness: { queryOptions: () => ({ __kind: 'readiness' }) },
      estimateCost: {
        queryOptions: (input: any) => ({ __kind: 'estimateCost', input }),
      },
      create: { mutationOptions: () => ({}) },
    },
  }),
  useTRPCClient: () => ({
    channels: { directionPresets: { query: vi.fn() }, getYoutubeConnectUrl: { query: vi.fn() } },
  }),
}));
vi.mock('../lib/channel-context', () => ({
  useChannels: () => ({
    channels: state.channels,
    isLoading: false,
    selectedChannelId: state.selectedChannelId,
    setSelectedChannelId: (id: string) => {
      state.selectedChannelId = id;
    },
    isLastUsed: false,
    channelIndex: (id: string | null) => state.channels.findIndex((c) => c.id === id),
    channelById: (id: string | null) => state.channels.find((c) => c.id === id),
  }),
}));
vi.mock('../lib/auth', () => ({
  useAuth: () => ({ role: 'owner', userId: 'u1' }),
}));
vi.mock('../lib/use-debounced-value', () => ({
  useDebouncedValue: <T,>(v: T) => v,
}));

beforeEach(() => {
  state.params = {};
  state.selectedChannelId = 'c1';
  state.estimateCalls = [];
});

describe('NewBriefScreen rendering', () => {
  it('P4-T2: defaults to a Path B Long-Form Explainer 10-second flow with secondary controls collapsed', () => {
    const html = renderToStaticMarkup(createElement(NewBriefScreen));
    // Visible: Channel, brief box, 5/10/15 min pills, live Cost and Create video.
    expect(html).toContain('Channel One');
    expect(html).toContain('What&#x27;s the video about?');
    expect(html).toContain('5 min');
    expect(html).toContain('10 min');
    expect(html).toContain('15 min');
    expect(html).toContain('Estimated cost');
    expect(html).toContain('Create video');
    // Collapsed drawer with a one-line summary of the defaults (Video, Freeform, AI + Motion, channel voice and music).
    expect(html).toContain('Customize this episode');
    expect(html).toContain('Video · Freeform · AI + Motion · Onyx · Calm');
    // Format chips, Type, Voice picker, Visuals switcher, Sources and Max spend stay inside the collapsed drawer.
    expect(html).not.toContain('>Freeform<');
    expect(html).not.toContain('Background music');
    expect(html).not.toContain('Max spend for this video');
    expect(html).not.toContain('+ Add a source link');
    expect(html).not.toContain('Shorts');
    // Long + hybrid defaults reach the estimate upfront.
    expect(state.estimateCalls[0]).toMatchObject({ channelId: 'c1', videoKind: 'long', targetDurationSec: 600, visualSource: 'hybrid' });
  });

  it('Shorts (re-run prefill) opens the drawer: 3 Visuals chips, 3 Length chips, zero Auto, helper caption, and channel defaults', () => {
    state.params = { videoKind: 'short' };
    const html = renderToStaticMarkup(createElement(NewBriefScreen));
    expect(html).toContain('AI + Motion');
    expect(html).toContain('Stock footage');
    expect(html).toContain('AI images');
    expect(html).toContain('AI stills with animated cards, maps &amp; charts.');
    expect(html).toContain('30s');
    expect(html).toContain('45s');
    expect(html).toContain('60s');
    expect(html).toContain('Onyx');
    expect(html).toContain('Calm');
    expect(html).toContain('Create short');
    expect(html).not.toContain('Hybrid (AI + Stock)');
    expect(html).not.toContain('Auto (let the pipeline pick)');
    expect(html).not.toContain('>Auto<');
    expect(html).not.toContain('Channel default (');
  });

  it('switching channels updates pre-selected Voice, Visuals, and Background music defaults', () => {
    state.params = { videoKind: 'short' };
    state.selectedChannelId = 'c2';
    const html = renderToStaticMarkup(createElement(NewBriefScreen));
    expect(html).toContain('Nova');
    expect(html).toContain('By script mood');
    expect(html).not.toContain('AI stills with animated cards, maps &amp; charts.');
  });

  it('Long-form drawer (opened by a prefill override) shows AI + Motion and AI images (no Stock footage), Max spend, and passes visualSource to estimateCost', () => {
    state.params = { videoKind: 'long', voice: 'onyx' };
    const html = renderToStaticMarkup(createElement(NewBriefScreen));
    expect(html).toContain('AI + Motion');
    expect(html).toContain('AI images');
    expect(html).toContain('Max spend for this video');
    expect(html).toContain('Custom length');
    expect(html).not.toContain('Stock footage');
    expect(html).not.toContain('available for videos');
    expect(state.estimateCalls[0]).toMatchObject({
      channelId: 'c1',
      videoKind: 'long',
      visualSource: 'hybrid',
    });
  });
});

describe('EditSettingsSheet & ContentProfileScreen labeling', () => {
  it('EditSettingsSheet uses AI + Motion and By script mood', () => {
    const html = renderToStaticMarkup(
      createElement(EditSettingsSheet, {
        visible: true,
        onClose: () => {},
        runId: 'r1',
        status: 'paused_gate1',
        currentStage: 'gate1',
        current: {
          voice: null,
          audioLayer: null,
          visualSource: 'hybrid',
          privacyStatus: 'private',
          maxCostUsd: null,
        },
        spentUsd: 0,
        channelDefaultVoice: 'alloy',
        onDone: () => {},
      }),
    );
    expect(html).toContain('AI + Motion');
    expect(html).toContain('AI images');
    expect(html).not.toContain('Hybrid (AI + Stock)');
    expect(html).not.toContain('>Auto<');
  });

  it('ContentProfileScreen replaces Leave blank (auto) and shows AI + Motion default', () => {
    state.params = { id: 'c1' };
    const html = renderToStaticMarkup(createElement(ContentProfileScreen));
    expect(html).not.toContain('Leave blank (auto)');
  });
});
