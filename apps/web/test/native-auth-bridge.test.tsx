// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
const wire=vi.hoisted(()=>({command:vi.fn(),me:vi.fn()}));
vi.mock("../src/lib/native-auth",()=>({nativeBridgeCommand:wire.command}));
vi.mock("../src/lib/api-client",()=>({getMe:wire.me}));
vi.mock("../src/components/consumer/players/ProfileComposition",()=>({AuthChooser:({onNativeLogin,onClose}:{onNativeLogin:()=>void;onClose:()=>void})=><div><button onClick={onNativeLogin}>Email success</button><button onClick={onClose}>Close login</button></div>}));
import { NativeAuthBridge } from "../src/components/consumer/players/NativeAuthBridge";
afterEach(()=>{cleanup();vi.resetAllMocks();});
const transactionId="a".repeat(43);
describe("native browser bridge interactions",()=>{
  it("binds on mount/reload but never completes without explicit account confirmation",async()=>{
    wire.command.mockResolvedValue({ok:true,data:{}});wire.me.mockResolvedValue({ok:true,data:{id:"user",displayName:"Test account",csrfToken:"csrf"}});
    const view=render(<NativeAuthBridge transactionId={transactionId}/>);
    await screen.findByText("Test account");expect(wire.command.mock.calls.map(c=>c[1])).toEqual(["bind"]);
    view.unmount();render(<NativeAuthBridge transactionId={transactionId}/>);await screen.findByText("Test account");
    expect(wire.command.mock.calls.map(c=>c[1])).toEqual(["bind","bind"]);
    wire.command.mockImplementation(()=>new Promise(()=>{}));
    fireEvent.click(screen.getByText("Вернуться в приложение"));fireEvent.click(screen.getByText("Вернуться в приложение"));
    expect(wire.command.mock.calls.filter(c=>c[1]==="complete")).toEqual([[transactionId,"complete","csrf"]]);
  });
  it("supports guest login, email completion, reread and explicit cancel without returning credentials",async()=>{
    wire.command.mockResolvedValue({ok:true,data:{}});wire.me.mockResolvedValueOnce({ok:false,status:401}).mockResolvedValue({ok:true,data:{id:"new",displayName:"New account",csrfToken:"new-csrf"}});
    render(<NativeAuthBridge transactionId={transactionId}/>);fireEvent.click(await screen.findByText("Войти"));fireEvent.click(screen.getByText("Email success"));
    await screen.findByText("New account");expect(wire.me).toHaveBeenCalledTimes(2);
    expect(wire.command.mock.calls.some(c=>c[1]==="complete")).toBe(false);
    fireEvent.click(screen.getByText("Отменить вход"));await screen.findByText(/Вход отменён/);
    expect(wire.command).toHaveBeenLastCalledWith(transactionId,"cancel","new-csrf");
  });
  it("offers honest recovery when binding fails and never authenticates on GET",async()=>{
    wire.command.mockResolvedValue({ok:false,status:401});render(<NativeAuthBridge transactionId={transactionId}/>);
    await screen.findByRole("alert");expect(wire.me).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Проверить снова"));await waitFor(()=>expect(wire.command).toHaveBeenCalledTimes(2));
    expect(wire.command.mock.calls.every(c=>c[1]==="bind")).toBe(true);
  });
});

it('native reauth binding never reads browser identity or enters ordinary login; start needs explicit confirmation',async()=>{
  wire.command.mockResolvedValue({ok:true,data:{ok:true,purpose:'native_reauth',provider:'vk'}});
  const view=render(<NativeAuthBridge transactionId={transactionId}/>);
  await screen.findByText('Подтвердить учётную запись');expect(wire.me).not.toHaveBeenCalled();expect(screen.queryByText('Войти')).toBeNull();
  expect(wire.command.mock.calls.map(c=>c[1])).toEqual(['bind']);
  view.unmount();render(<NativeAuthBridge transactionId={transactionId}/>);await screen.findByText('Подтвердить учётную запись');
  wire.command.mockImplementation(()=>new Promise(()=>{}));fireEvent.click(screen.getByText('Подтвердить учётную запись'));fireEvent.click(screen.getByText('Подтвердить учётную запись'));
  expect(wire.command.mock.calls.filter(c=>c[1]==='reauth-start')).toEqual([[transactionId,'reauth-start']]);
  expect(wire.command.mock.calls.some(c=>c[1]==='complete')).toBe(false);expect(wire.me).not.toHaveBeenCalled();
});
it('unknown purpose/provider fails closed and management start refuses an untrusted authorization URL',async()=>{
  for(const data of [{purpose:'future'},{purpose:'native_reauth',provider:'apple'}]) {
    wire.command.mockResolvedValue({ok:true,data});const view=render(<NativeAuthBridge transactionId={transactionId}/>);await screen.findByRole('alert');expect(wire.me).not.toHaveBeenCalled();view.unmount();
  }
  wire.command.mockResolvedValueOnce({ok:true,data:{purpose:'native_reauth',provider:'yandex'}}).mockResolvedValue({ok:true,data:{authorizationUrl:'https://evil.test/private'}});
  render(<NativeAuthBridge transactionId={transactionId}/>);fireEvent.click(await screen.findByText('Подтвердить учётную запись'));await screen.findByRole('alert');
  expect(screen.queryByText('Проверить снова')).toBeNull();expect(wire.me).not.toHaveBeenCalled();
});

it('native attach stages selected-provider confirmation without ambient account/login and starts once',async()=>{
  for(const provider of ['vk','yandex']) {
    wire.command.mockResolvedValue({ok:true,data:{purpose:'native_attach',provider}});
    const view=render(<NativeAuthBridge transactionId={transactionId}/>);
    await screen.findByText('Подключение способа входа');
    expect(screen.getByText(/Подключение произойдёт только после отдельного подтверждения в приложении/)).toBeTruthy();
    expect(wire.me).not.toHaveBeenCalled();expect(screen.queryByText('Войти')).toBeNull();
    expect(screen.queryByText('Вернуться в приложение')).toBeNull();
    wire.command.mockImplementation(()=>new Promise(()=>{}));
    fireEvent.click(screen.getByText('Подтвердить учётную запись'));fireEvent.click(screen.getByText('Подтвердить учётную запись'));
    expect(wire.command.mock.calls.filter(c=>c[1]==='attach-start')).toEqual([[transactionId,'attach-start']]);
    expect(wire.command.mock.calls.some(c=>c[1]==='complete'||c[1]==='reauth-start')).toBe(false);
    view.unmount();vi.clearAllMocks();
  }
});
it('native attach refuses unknown provider and untrusted authorization URL without ordinary login recovery',async()=>{
  wire.command.mockResolvedValue({ok:true,data:{purpose:'native_attach',provider:'apple'}});
  const view=render(<NativeAuthBridge transactionId={transactionId}/>);await screen.findByRole('alert');expect(wire.me).not.toHaveBeenCalled();view.unmount();
  wire.command.mockResolvedValueOnce({ok:true,data:{purpose:'native_attach',provider:'vk'}}).mockResolvedValue({ok:true,data:{authorizationUrl:'https://evil.test/private'}});
  render(<NativeAuthBridge transactionId={transactionId}/>);fireEvent.click(await screen.findByText('Подтвердить учётную запись'));await screen.findByRole('alert');
  expect(screen.queryByText('Проверить снова')).toBeNull();expect(wire.me).not.toHaveBeenCalled();
  expect(wire.command.mock.calls.some(c=>c[1]==='complete')).toBe(false);
});
