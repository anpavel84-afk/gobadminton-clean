/** @vitest-environment jsdom */
/** #708 first-contact inbox refresh. All people/receipts/transport below are TEST FIXTURES. */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement, type AnchorHTMLAttributes, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiResult } from "../src/lib/api-client";
import type { Me, PublicPlayer } from "../src/lib/consumer-types";
import type { ContactResult, ContactState, InboxPage } from "../src/lib/messaging-types";

const transport = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  getMe: vi.fn(),
  getPlayer: vi.fn(),
  getContactState: vi.fn(),
  listInbox: vi.fn(),
  getConversation: vi.fn(),
}));

const nav = vi.hoisted(() => ({
  search: "to=peer-1",
  push: vi.fn((url: string) => {
    const query = url.includes("?") ? url.slice(url.indexOf("?") + 1) : "";
    nav.search = query;
  }),
}));

vi.mock("next/link", () => ({
  default: (props: AnchorHTMLAttributes<HTMLAnchorElement>) => createElement("a", props),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: nav.push, replace: nav.push }),
  useSearchParams: () => new URLSearchParams(nav.search),
}));
vi.mock("../src/lib/api-client", async original => ({
  ...(await original<Record<string, unknown>>()),
  apiFetch: transport.apiFetch,
  getMe: transport.getMe,
  getPlayer: transport.getPlayer,
}));
vi.mock("../src/lib/messaging-api", async original => ({
  ...(await original<Record<string, unknown>>()),
  getContactState: transport.getContactState,
  listInbox: transport.listInbox,
  getConversation: transport.getConversation,
}));
vi.mock("../src/components/consumer/ConsumerShell", () => ({
  ConsumerShell: ({ children }: { children: ReactNode }) => createElement("main", null, children),
}));
vi.mock("../src/components/consumer/RootNav", () => ({ RootNav: () => null }));
vi.mock("../src/components/consumer/messages/DirectConversation", () => ({
  DirectConversation: ({ id }: { id: string }) => createElement("div", { "data-testid": "direct-conversation" }, id),
}));
vi.mock("../src/components/consumer/messages/GameConversation", () => ({
  GameConversation: () => null,
}));
vi.mock("../src/components/consumer/messages/InvitationDetail", () => ({
  InvitationDetail: () => null,
}));
vi.mock("../src/components/consumer/messages/InvitationChooser", () => ({
  InvitationChooser: () => null,
}));

import { MessagesPage } from "../src/components/consumer/messages/MessagesPage";
import { foregroundUpdates } from "../src/lib/foreground-updates";

const me: Me = {
  id: "fixture-actor",
  displayName: "PRIVATE NAME MUST NOT APPEAR",
  csrfToken: "fixture-csrf",
  locale: "ru",
  linkedProviders: [],
};
const peer: PublicPlayer = {
  publicPlayerId: "peer-1",
  displayName: "Мария Тестова",
  cityId: null,
  areaKey: null,
  level: null,
  bio: null,
  trainer: false,
  lookingForGame: false,
  canRequestContact: true,
  avatar: { uploadedUrl: null, providerUrl: null },
};
const emptyInbox: InboxPage = {
  items: [],
  nextCursor: null,
  counts: { pendingRequestCount: 0, pendingInvitationCount: 0, dmUnread: 0, gameChatUnread: 0 },
};
const conversation = {
  id: "conv-1",
  kind: "direct" as const,
  version: 1,
  peer: { publicPlayerId: peer.publicPlayerId, displayName: peer.displayName, avatar: peer.avatar },
  role: "initiator" as const,
  requestState: "pending" as const,
  lastMessageAt: "2030-01-01T12:00:01Z",
  lastMessageSeq: "1",
  readThroughSeq: "0",
  unreadCount: 0,
  archived: false,
  muted: false,
  requestExpiresAt: null,
  createdAt: "2030-01-01T12:00:00Z",
};
const contactResult: ContactResult = {
  conversation,
  receipt: {
    messageId: "msg-1",
    conversationId: conversation.id,
    seq: "1",
    createdAt: conversation.lastMessageAt!,
    outcome: "created",
  },
};
const inboxWithThread: InboxPage = {
  items: [{
    kind: "dm_request",
    id: conversation.id,
    lastActivityAt: conversation.lastMessageAt!,
    title: peer.displayName,
    subtitle: "Привет из первого контакта",
    unreadCount: 0,
    attention: true,
    conversationId: conversation.id,
    invitationId: null,
    gameId: null,
    peer: conversation.peer,
    requestState: "pending",
    invitationStatus: null,
    muted: false,
  }],
  nextCursor: null,
  counts: { pendingRequestCount: 1, pendingInvitationCount: 0, dmUnread: 0, gameChatUnread: 0 },
};
const noneContact: ContactState = {
  targetPublicPlayerId: peer.publicPlayerId,
  state: "none",
  canRequestContact: true,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function inboxPanel() {
  return document.querySelector<HTMLElement>(".inbox-panel") ?? document.body;
}

beforeEach(() => {
  vi.clearAllMocks();
  foregroundUpdates.clear();
  sessionStorage.clear();
  nav.search = `to=${peer.publicPlayerId}`;
  nav.push.mockClear();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("721"),
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
  vi.stubGlobal("crypto", { randomUUID: () => "fixture-idempotency-key" });
  transport.getMe.mockResolvedValue({ ok: true, status: 200, data: me });
  transport.getContactState.mockResolvedValue({ ok: true, status: 200, data: noneContact });
  transport.getPlayer.mockResolvedValue({ ok: true, status: 200, data: peer });
  transport.listInbox.mockResolvedValue({ ok: true, status: 200, data: emptyInbox });
  transport.apiFetch.mockResolvedValue({ ok: true, status: 201, data: contactResult });
});

afterEach(() => {
  cleanup();
  foregroundUpdates.clear();
  vi.unstubAllGlobals();
});

async function readyFirstContact() {
  render(createElement(MessagesPage));
  await screen.findByRole("button", { name: "Отправить" });
  await waitFor(() => expect(inboxPanel().textContent).toMatch(/Пока нет сообщений/));
  const textarea = screen.getByRole("textbox");
  fireEvent.change(textarea, { target: { value: "Привет из первого контакта" } });
  return screen.getByRole("button", { name: "Отправить" });
}

describe("WEB708 first-contact inbox refresh", () => {
  it("refreshes inbox and navigates immediately after confirmed NewContact success", async () => {
    let inboxCalls = 0;
    transport.listInbox.mockImplementation(async () => {
      inboxCalls += 1;
      if (inboxCalls === 1) return { ok: true, status: 200, data: emptyInbox };
      return { ok: true, status: 200, data: inboxWithThread };
    });

    const send = await readyFirstContact();
    const callsBefore = transport.listInbox.mock.calls.length;
    fireEvent.click(send);

    await waitFor(() => {
      expect(nav.push).toHaveBeenCalledWith(`/messages?conversation=${encodeURIComponent(conversation.id)}`);
    });
    await waitFor(() => {
      expect(inboxPanel().textContent).toContain(peer.displayName);
      expect(inboxPanel().querySelector(`a[href="/messages?conversation=${conversation.id}"]`)).toBeTruthy();
      expect(inboxPanel().textContent).toContain("Запрос на общение");
    }, { timeout: 2000 });

    expect(transport.listInbox.mock.calls.length).toBeGreaterThan(callsBefore);
    expect(transport.apiFetch).toHaveBeenCalledTimes(1);
    expect(transport.apiFetch.mock.calls[0]?.[0]).toBe("/v1/conversations/requests");
    expect(transport.apiFetch.mock.calls[0]?.[1]).toMatchObject({
      method: "POST",
      csrfToken: me.csrfToken,
      headers: { "Idempotency-Key": "fixture-idempotency-key" },
    });
    expect(inboxPanel().textContent).not.toContain(me.displayName);
  });

  it("does not invalidate, navigate, or auto-retry on failure or UNKNOWN", async () => {
    const send = await readyFirstContact();
    const callsAfterReady = transport.listInbox.mock.calls.length;

    transport.apiFetch.mockResolvedValueOnce({ ok: false, status: 422, error: "rejected", problem: {
      code: "PRIVATE_TEXT_CONTENT_REJECTED", title: "t", status: 422, type: "", requestId: "r1",
    } });
    fireEvent.click(send);
    await waitFor(() => expect(screen.getByText("Сообщение не отправлено. Измените текст и попробуйте снова.")).toBeTruthy());
    expect(nav.push).not.toHaveBeenCalled();
    expect(transport.listInbox.mock.calls.length).toBe(callsAfterReady);
    expect(inboxPanel().textContent).toMatch(/Пока нет сообщений/);
    expect(transport.apiFetch).toHaveBeenCalledTimes(1);

    // onRefresh reloads contact state; wait until the composer is usable again.
    const retrySend = await screen.findByRole("button", { name: "Отправить" });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Вторая попытка" } });
    transport.apiFetch.mockResolvedValueOnce({ ok: false, status: 0, error: "unknown" });
    fireEvent.click(retrySend);
    await waitFor(() => expect(screen.getByRole("button", { name: "Проверить отправку" })).toBeTruthy());
    expect(nav.push).not.toHaveBeenCalled();
    expect(transport.listInbox.mock.calls.length).toBe(callsAfterReady);
    expect(inboxPanel().textContent).toMatch(/Пока нет сообщений/);
    expect(transport.apiFetch).toHaveBeenCalledTimes(2);

    // No automatic replay while UNKNOWN is latched.
    const form = screen.getByRole("textbox").closest("form");
    expect(form).toBeTruthy();
    fireEvent.submit(form!);
    expect(transport.apiFetch).toHaveBeenCalledTimes(2);
  });

  it("keeps dirty-queue refresh when an in-flight empty inbox completes after success invalidate", async () => {
    const firstInbox = deferred<ApiResult<InboxPage>>();
    let inboxCalls = 0;
    transport.listInbox.mockImplementation(() => {
      inboxCalls += 1;
      if (inboxCalls === 1) return firstInbox.promise;
      return Promise.resolve({ ok: true, status: 200, data: inboxWithThread });
    });

    render(createElement(MessagesPage));
    await screen.findByRole("button", { name: "Отправить" });
    expect(inboxCalls).toBe(1);
    expect(inboxPanel().textContent).not.toContain(peer.displayName);

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Привет из первого контакта" } });
    fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
    await waitFor(() => expect(nav.push).toHaveBeenCalled());
    expect(inboxCalls).toBe(1);

    await act(async () => {
      firstInbox.resolve({ ok: true, status: 200, data: emptyInbox });
    });

    await waitFor(() => {
      expect(inboxCalls).toBeGreaterThan(1);
      expect(inboxPanel().textContent).toContain(peer.displayName);
      expect(inboxPanel().querySelector(`a[href="/messages?conversation=${conversation.id}"]`)).toBeTruthy();
      expect(inboxPanel().textContent).toContain("Запрос на общение");
    }, { timeout: 2000 });
  });
});
