import { describe, it, expect, afterEach, vi } from 'vitest';
import { resolveDropTarget, dropPrivileges, assertPrivilegesDropped } from '../server/privdrop';

const env = { ...process.env };
afterEach(() => {
  process.env = { ...env };
  vi.restoreAllMocks();
});

function asRoot(sudo: Record<string, string | undefined>) {
  vi.spyOn(process, 'getuid').mockReturnValue(0);
  Object.assign(process.env, sudo);
  for (const [k, v] of Object.entries(sudo)) if (v === undefined) delete process.env[k];
}

describe('resolveDropTarget', () => {
  it('drops to the sudo user when root via sudo', () => {
    asRoot({ SUDO_UID: '501', SUDO_GID: '20', NETPORT_NO_PRIVDROP: undefined });
    expect(resolveDropTarget()).toEqual({ uid: 501, gid: 20 });
  });
  it('does not drop when not root, opted out, or sudo env is missing/root', () => {
    vi.spyOn(process, 'getuid').mockReturnValue(501);
    expect(resolveDropTarget()).toBeNull();
    vi.restoreAllMocks();
    asRoot({ SUDO_UID: '501', SUDO_GID: '20', NETPORT_NO_PRIVDROP: '1' });
    expect(resolveDropTarget()).toBeNull();
    asRoot({ SUDO_UID: '0', SUDO_GID: '0', NETPORT_NO_PRIVDROP: undefined });
    expect(resolveDropTarget()).toBeNull();
    asRoot({ SUDO_UID: 'abc', SUDO_GID: '20', NETPORT_NO_PRIVDROP: undefined });
    expect(resolveDropTarget()).toBeNull();
  });
});

describe('dropPrivileges / assertPrivilegesDropped', () => {
  it('fails closed when setgroups fails, before setuid', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);
    vi.spyOn(process, 'setgid').mockImplementation(() => {});
    vi.spyOn(process, 'setgroups').mockImplementation(() => {
      throw new Error('EPERM');
    });
    const setuid = vi.spyOn(process, 'setuid').mockImplementation(() => {});
    dropPrivileges({ uid: 501, gid: 20 });
    expect(exit).toHaveBeenCalledWith(1);
    expect(setuid).not.toHaveBeenCalled();
  });

  it('exits when brokered and supplementary groups were not shed', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);
    vi.spyOn(process, 'getuid').mockReturnValue(501);
    vi.spyOn(process, 'getegid').mockReturnValue(20);
    const groups = vi.spyOn(process, 'getgroups').mockReturnValue([20]);
    assertPrivilegesDropped(true);
    expect(exit).not.toHaveBeenCalled();
    groups.mockReturnValue([20, 0]);
    assertPrivilegesDropped(false); // no drop happened: groups are whatever the user has
    expect(exit).not.toHaveBeenCalled();
    assertPrivilegesDropped(true);
    expect(exit).toHaveBeenCalledWith(1);
  });
});
