/**
 * Minimal typing for the Electron `<webview>` element. The renderer never imports Electron types:
 * the tag is created imperatively and only the navigation surface used by `BrowserPanel` is declared.
 */
export interface LocaCodeWebviewElement extends HTMLElement {
  src: string;
  loadURL(url: string): Promise<void>;
  reload(): void;
  stop(): void;
  goBack(): void;
  goForward(): void;
  canGoBack(): boolean;
  canGoForward(): boolean;
  getURL(): string;
  getTitle(): string;
  isLoading(): boolean;
  addEventListener(type: string, listener: (event: Event) => void, options?: AddEventListenerOptions): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
}

export interface NavigateEvent extends Event {
  url: string;
  isMainFrame?: boolean;
}

export interface FailLoadEvent extends Event {
  errorCode: number;
  errorDescription: string;
  validatedURL: string;
  isMainFrame?: boolean;
}

export interface TitleEvent extends Event {
  title: string;
}
