export interface MintedToken {
  token: string;
  expiresAtMs: number;
}

/**
 * A minted token, reused until it is within `marginMs` of its end. Concurrent callers share one
 * mint instead of each asking for a token.
 */
export class TokenCache {
  private cached?: MintedToken;
  private minting?: Promise<MintedToken>;

  constructor(
    private readonly options: {
      mint: () => Promise<MintedToken>;
      marginMs: number;
      now: () => number;
    },
  ) {}

  async get(): Promise<string> {
    if (this.cached && this.cached.expiresAtMs - this.options.now() > this.options.marginMs) {
      return this.cached.token;
    }
    this.minting ??= this.options
      .mint()
      .then((minted) => {
        this.cached = minted;
        return minted;
      })
      .finally(() => {
        this.minting = undefined;
      });
    return (await this.minting).token;
  }

  /** Forgets `token` when it is still the cached one, so the next get mints anew. */
  drop(token: string): void {
    if (this.cached?.token === token) this.cached = undefined;
  }
}
