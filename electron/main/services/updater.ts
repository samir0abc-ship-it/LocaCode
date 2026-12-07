import { nowIso } from '../../../src/core/util';
import { LocaError } from '../../../src/core/errors';

/**
 * Update service. This build ships no auto-updater and performs no update network call: the
 * placeholder is honest about that. A future release can implement `check()` against a signed feed;
 * until then the UI must say "manual updates" rather than implying a silent background check.
 */

export type UpdateState = 'disabled' | 'idle' | 'checking' | 'available' | 'error';

export interface UpdateStatus {
  state: UpdateState;
  currentVersion: string;
  channel: 'manual';
  autoUpdate: false;
  feedConfigured: boolean;
  message: string;
  checkedAt?: string;
}

export interface UpdateServiceOptions {
  currentVersion: string;
  mock: boolean;
  feedUrl?: string;
}

export class UpdateService {
  private state: UpdateState = 'disabled';
  private checkedAt: string | undefined;

  constructor(private readonly options: UpdateServiceOptions) {}

  status(): UpdateStatus {
    return {
      state: this.state,
      currentVersion: this.options.currentVersion,
      channel: 'manual',
      autoUpdate: false,
      feedConfigured: Boolean(this.options.feedUrl),
      message:
        'Automatic updates are not enabled in this build. LocaCode never checks for updates in the background; download a release manually when you choose.',
      ...(this.checkedAt ? { checkedAt: this.checkedAt } : {}),
    };
  }

  /** Manual check only. No request is made; this returns the honest state. */
  async check(): Promise<UpdateStatus> {
    this.checkedAt = nowIso();
    this.state = 'disabled';
    return this.status();
  }

  apply(): never {
    throw new LocaError(
      'UPDATE_UNAVAILABLE',
      'No downloaded update is staged. Install a release manually; this build has no auto-apply path.',
    );
  }
}
