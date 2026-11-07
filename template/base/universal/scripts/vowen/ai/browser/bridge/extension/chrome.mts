export interface BrowserBridgePort {
  disconnect(): void
  onDisconnect: {
    addListener(listener: () => void): void
    removeListener(listener: () => void): void
  }
  onMessage: {
    addListener(listener: (message: BrowserBridgeRecord) => void): void
    removeListener(listener: (message: BrowserBridgeRecord) => void): void
  }
  postMessage(message: BrowserBridgeRecord): void
}

export interface BrowserBridgeRecord {
  fileSize?: number | undefined
  filename?: string | undefined
  helpId?: string | undefined
  nonce?: string | undefined
  operation?: string | undefined
  outcome?: string | undefined
  payload?: BrowserBridgeRecord | undefined
  requestId?: string | undefined
  state?: string | undefined
  [key: string]: unknown
}

export interface BrowserBridgeTab {
  incognito?: boolean | undefined
  id?: number | undefined
  pendingUrl?: string | undefined
  status?: string | undefined
  url?: string | undefined
  windowId: number
}

export interface BrowserBridgeWindow {
  height?: number | undefined
  id?: number | undefined
  tabs?: BrowserBridgeTab[] | undefined
  width?: number | undefined
}

export interface BrowserBridgeExtensionInfo {
  enabled: boolean
  id: string
}

export interface BrowserBridgeChrome {
  alarms?:
    | {
        clear(name: string): Promise<boolean>
        create(
          name: string,
          info: { periodInMinutes: number },
        ): void | Promise<void>
        onAlarm: {
          addListener(listener: (alarm: { name: string }) => void): void
          removeListener(listener: (alarm: { name: string }) => void): void
        }
      }
    | undefined
  action?:
    | {
        setIcon(options: { path: Record<number, string> }): Promise<void>
        setTitle(options: { title: string }): Promise<void>
        onClicked: {
          addListener(listener: (tab: BrowserBridgeTab) => void): void
        }
      }
    | undefined
  debugger: {
    attach(target: { tabId: number }, version: string): Promise<void>
    detach(target: { tabId: number }): Promise<void>
    sendCommand(
      target: { tabId: number },
      method: 'DOM.getDocument' | 'DOM.querySelector' | 'DOM.setFileInputFiles',
      parameters?: BrowserBridgeRecord | undefined,
    ): Promise<BrowserBridgeRecord>
  }
  downloads: {
    download(options: BrowserBridgeRecord): Promise<number>
    onCreated: {
      addListener(listener: (item: BrowserBridgeDownload) => void): void
      removeListener(listener: (item: BrowserBridgeDownload) => void): void
    }
    search(query: BrowserBridgeRecord): Promise<BrowserBridgeDownload[]>
  }
  management?:
    | {
        get(id: string): Promise<BrowserBridgeExtensionInfo>
      }
    | undefined
  runtime: {
    getContexts?(filter: { contextTypes: string[] }): Promise<
      Array<{
        contextType: string
        documentId?: string | undefined
        documentUrl?: string | undefined
        tabId?: number | undefined
        windowId?: number | undefined
      }>
    >
    connectNative(name: string): BrowserBridgePort
    getManifest(): {
      action?:
        | {
            default_icon?: Record<number, string> | undefined
            default_popup?: string | undefined
          }
        | undefined
      content_scripts?:
        | Array<{
            all_frames?: boolean | undefined
            css?: string[] | undefined
            js?: string[] | undefined
            matches?: string[] | undefined
            run_at?: string | undefined
          }>
        | undefined
      side_panel?: unknown | undefined
      version_name?: string | undefined
    }
    getURL(path: string): string
    id: string
    lastError?: { message?: string | undefined } | undefined
    reload(): void
    onMessage: {
      addListener(
        listener: (
          message: BrowserBridgeRecord,
          sender: {
            documentId?: string | undefined
            frameId?: number | undefined
            id?: string | undefined
            tab?: BrowserBridgeTab | undefined
            url?: string | undefined
          },
          sendResponse: (response?: unknown | undefined) => void,
        ) => boolean | undefined | void,
      ): void
    }
    sendMessage(
      message: BrowserBridgeRecord,
    ): Promise<BrowserBridgeRecord | undefined>
  }
  scripting: {
    executeScript<Arguments extends unknown[], Result>(options: {
      args?: Arguments | undefined
      func: (...args: Arguments) => Result | Promise<Result>
      target: { tabId: number; documentIds?: string[] | undefined }
      world?: 'ISOLATED' | 'MAIN' | undefined
    }): Promise<[{ documentId?: string | undefined; result: Awaited<Result> }]>
  }
  sidePanel?:
    | {
        onOpened?:
          | {
              addListener(
                listener: (info: {
                  path: string
                  tabId?: number | undefined
                  windowId: number
                }) => void,
              ): void
            }
          | undefined
        open(options: { tabId: number }): Promise<void>
        setOptions(options: {
          enabled: boolean
          path: string
          tabId: number
        }): Promise<void>
        setPanelBehavior?(options: {
          openPanelOnActionClick: boolean
        }): Promise<void>
      }
    | undefined
  storage: {
    onChanged?:
      | {
          addListener(
            listener: (changes: BrowserBridgeRecord, areaName: string) => void,
          ): void
        }
      | undefined
    session: {
      get(key: string): Promise<BrowserBridgeRecord>
      getBytesInUse(key?: string | undefined): Promise<number>
      remove(key: string): Promise<void>
      setAccessLevel(options: {
        accessLevel: 'TRUSTED_CONTEXTS'
      }): Promise<void>
      set(value: BrowserBridgeRecord): Promise<void>
    }
    local: {
      get(key: string): Promise<BrowserBridgeRecord>
      remove(key: string): Promise<void>
      setAccessLevel?(options: {
        accessLevel: 'TRUSTED_CONTEXTS'
      }): Promise<void>
      set(value: BrowserBridgeRecord): Promise<void>
    }
  }
  tabGroups: {
    query(options: {
      title: string
    }): Promise<Array<{ id: number; title: string; windowId: number }>>
    update(groupId: number, options: { title: string }): Promise<unknown>
  }
  tabs: {
    query(options: {
      groupId?: number | undefined
      url?: string[] | undefined
    }): Promise<BrowserBridgeTab[]>
    onUpdated: {
      addListener(
        listener: (
          tabId: number,
          changeInfo: { url?: string | undefined; status?: string | undefined },
          tab: BrowserBridgeTab,
        ) => void,
      ): void
    }
    onRemoved: {
      addListener(listener: (tabId: number) => void): void
    }
    create?(options: BrowserBridgeRecord): Promise<BrowserBridgeTab>
    get(tabId: number): Promise<BrowserBridgeTab>
    group(options: {
      groupId?: number | undefined
      tabIds: number[]
    }): Promise<number>
    remove(tabId: number | number[]): Promise<void>
    reload(tabId: number): Promise<void>
    sendMessage?(
      tabId: number,
      message: BrowserBridgeRecord,
    ): Promise<BrowserBridgeRecord | undefined>
    update(
      tabId: number,
      options: BrowserBridgeRecord,
    ): Promise<BrowserBridgeTab>
  }
  windows: {
    create(options: BrowserBridgeRecord): Promise<BrowserBridgeWindow>
    get(windowId: number): Promise<BrowserBridgeWindow>
    remove(windowId: number): Promise<void>
    update(
      windowId: number,
      options: BrowserBridgeRecord,
    ): Promise<BrowserBridgeWindow>
  }
}

export interface BrowserBridgeDownload {
  fileSize: number
  filename: string
  finalUrl?: string | undefined
  id: number
  state: string
  url: string
}

export const extensionChrome = (
  globalThis as unknown as { chrome: BrowserBridgeChrome }
).chrome
