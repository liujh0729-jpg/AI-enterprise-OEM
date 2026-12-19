/** Host-independent binding tests for the Win32 DACL and replacement helpers. */

import { toNamespacedPath } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

type GetFileSecurityW = (
  path: string,
  requestedInformation: number,
  descriptor: Buffer | null,
  length: number,
  needed: [number],
) => number
type SetFileSecurityW = (path: string, securityInformation: number, descriptor: Buffer) => number
type ReplaceFileW = (
  replaced: string,
  replacement: string,
  backup: null,
  flags: number,
  exclude: null,
  reserved: null,
) => number

interface NativeMock {
  getFileSecurityW: GetFileSecurityW
  setFileSecurityW: SetFileSecurityW
  replaceFileW: ReplaceFileW
  getLastError: () => number
}

async function importWithNative(native: NativeMock): Promise<typeof import('../src/win32.ts')> {
  vi.resetModules()
  vi.doMock('koffi', () => ({
    default: {
      load: () => ({
        func: (definition: string) => {
          if (definition.includes('GetFileSecurityW')) return native.getFileSecurityW
          if (definition.includes('SetFileSecurityW')) return native.setFileSecurityW
          if (definition.includes('ReplaceFileW')) return native.replaceFileW
          if (definition.includes('GetLastError')) return native.getLastError
          throw new Error(`unexpected native function: ${definition}`)
        },
      }),
    },
  }))
  return import('../src/win32.ts')
}

function successfulNative(descriptor: Buffer): NativeMock & { installed: Buffer[]; replacements: string[][] } {
  let lastError = 0
  const installed: Buffer[] = []
  const replacements: string[][] = []
  return {
    installed,
    replacements,
    getLastError: () => lastError,
    getFileSecurityW: (_path, _requested, output, _length, needed) => {
      needed[0] = descriptor.length
      if (output === null) {
        lastError = 122
        return 0
      }
      descriptor.copy(output)
      lastError = 0
      return 1
    },
    setFileSecurityW: (_path, information, value) => {
      expect(information).toBe(0x80000004)
      installed.push(Buffer.from(value))
      lastError = 0
      return 1
    },
    replaceFileW: (replaced, replacement, backup, flags, exclude, reserved) => {
      expect([backup, flags, exclude, reserved]).toEqual([null, 0, null, null])
      replacements.push([replaced, replacement])
      lastError = 0
      return 1
    },
  }
}

afterEach(() => {
  vi.doUnmock('koffi')
  vi.resetModules()
})

/** ACE types the DACL tests use: an allow entry, a deny entry, and an object-specific allow entry. */
const ALLOW = 0
const DENY = 1

/**
 * Build a self-relative security descriptor carrying one DACL with the given ACEs:
 * header (Revision@0, Sbz1@1, Control@2, Owner@4, Group@8, Sacl@12, Dacl@16), the ACL at offset 20,
 * then each ACE as type@0, flags@1, size@2, mask@4, inline SID@8.
 * @param aces - trustee SID (`authority` then sub-authorities), access mask, and ACE type per entry.
 * @returns the descriptor bytes as GetFileSecurityW would return them.
 */
function daclDescriptor(
  aces: ReadonlyArray<{ type: number, mask: number, flags?: number, sid: readonly number[] }>,
): Buffer {
  const aceBuffers = aces.map(({ type, mask, flags = 0, sid: [authority, ...subAuthorities] }) => {
    const sid = Buffer.alloc(8 + subAuthorities.length * 4)
    sid.writeUInt8(1, 0) // Revision
    sid.writeUInt8(subAuthorities.length, 1)
    sid.writeUInt16BE(authority!, 6) // identifier authority, big-endian in its last two bytes
    subAuthorities.forEach((value, index) => sid.writeUInt32LE(value, 8 + index * 4))
    const ace = Buffer.alloc(8 + sid.length)
    ace.writeUInt8(type, 0)
    ace.writeUInt8(flags, 1)
    ace.writeUInt16LE(ace.length, 2)
    ace.writeUInt32LE(mask, 4)
    sid.copy(ace, 8)
    return ace
  })
  const aclSize = 8 + aceBuffers.reduce((total, ace) => total + ace.length, 0)
  const descriptor = Buffer.alloc(20 + aclSize)
  descriptor.writeUInt8(1, 0) // Revision
  descriptor.writeUInt16LE(0x8000, 2) // Control: SE_SELF_RELATIVE
  descriptor.writeUInt32LE(20, 16) // Dacl offset
  descriptor.writeUInt8(2, 20) // AclRevision
  descriptor.writeUInt16LE(aclSize, 22)
  descriptor.writeUInt16LE(aceBuffers.length, 24)
  let offset = 28
  for (const ace of aceBuffers) {
    ace.copy(descriptor, offset)
    offset += ace.length
  }
  return descriptor
}

/** SID NT authority followed by sub-authorities: S-1-<authority>-<subs...>. */
const NT = 5
/** SID of the built-in Administrators group (S-1-5-32-544). */
const ADMINISTRATORS = [NT, 32, 544]
/** SID of SYSTEM (S-1-5-18). */
const SYSTEM = [NT, 18]
/** SID of the owning user (S-1-5-21-1-2-3-1001). */
const OWNER = [NT, 21, 1, 2, 3, 1001]
/** SID of Everyone (S-1-1-0). */
const EVERYONE = [1, 0]
/** SID of Authenticated Users (S-1-5-11). */
const AUTHENTICATED_USERS = [NT, 11]
/** SID of the built-in Users group (S-1-5-32-545). */
const USERS = [NT, 32, 545]
/** FILE_ALL_ACCESS. */
const FULL = 0x1F01FF

describe('assertPrivateFileWin32', () => {
  it('accepts a DACL whose write grants name only the owner, Administrators, and SYSTEM', async () => {
    const native = successfulNative(daclDescriptor([
      { type: ALLOW, mask: FULL, sid: OWNER },
      { type: ALLOW, mask: FULL, sid: ADMINISTRATORS },
      { type: ALLOW, mask: FULL, sid: SYSTEM },
    ]))
    const { assertPrivateFileWin32 } = await importWithNative(native)
    await expect(assertPrivateFileWin32('secret.env')).resolves.toBeUndefined()
  })

  it('rejects a write grant to Everyone, inherited or not, and names the icacls repair', async () => {
    for (const flags of [0, 0x10]) {
      const native = successfulNative(daclDescriptor([
        { type: ALLOW, mask: FULL, flags, sid: OWNER },
        { type: ALLOW, mask: FULL, flags, sid: EVERYONE },
      ]))
      const { assertPrivateFileWin32 } = await importWithNative(native)
      const failure = assertPrivateFileWin32('secret.env')
      await expect(failure).rejects.toThrow(/Everyone/u)
      await expect(failure).rejects.toThrow(/icacls/u)
      await expect(failure).rejects.toThrow(/secret\.env/u)
    }
  })

  it('reports every broad trustee that holds write, once each', async () => {
    const native = successfulNative(daclDescriptor([
      { type: ALLOW, mask: 0x2, sid: AUTHENTICATED_USERS }, // FILE_WRITE_DATA
      { type: ALLOW, mask: 0x10000, sid: USERS }, // DELETE
      { type: ALLOW, mask: 0x40000000, sid: EVERYONE }, // GENERIC_WRITE
      { type: ALLOW, mask: 0x2, sid: EVERYONE },
    ]))
    const { assertPrivateFileWin32 } = await importWithNative(native)
    const failure = assertPrivateFileWin32('secret.env')
    await expect(failure).rejects.toThrow(/Authenticated Users, Users, Everyone/u)
    await expect(failure).rejects.not.toThrow(/Everyone, Everyone/u)
  })

  it('ignores read-only grants and write denials for broad trustees', async () => {
    const native = successfulNative(daclDescriptor([
      { type: ALLOW, mask: 0x120089, sid: EVERYONE }, // read + execute
      { type: DENY, mask: FULL, sid: AUTHENTICATED_USERS },
    ]))
    const { assertPrivateFileWin32 } = await importWithNative(native)
    await expect(assertPrivateFileWin32('secret.env')).resolves.toBeUndefined()
  })

  it('accepts a descriptor with no DACL and stops at a malformed ACE', async () => {
    const nullDacl = daclDescriptor([])
    nullDacl.writeUInt32LE(0, 16)
    const { assertPrivateFileWin32 } = await importWithNative(successfulNative(nullDacl))
    await expect(assertPrivateFileWin32('secret.env')).resolves.toBeUndefined()

    const malformed = daclDescriptor([{ type: ALLOW, mask: FULL, sid: EVERYONE }])
    malformed.writeUInt16LE(0, 28 + 2) // AceSize 0 would loop forever if trusted
    const { assertPrivateFileWin32: checkMalformed } = await importWithNative(successfulNative(malformed))
    await expect(checkMalformed('secret.env')).resolves.toBeUndefined()
  })

  it('surfaces the DACL read failure unchanged', async () => {
    const native = successfulNative(Buffer.from([1]))
    native.getFileSecurityW = (_path, _requested, _output, _length, needed) => {
      needed[0] = 0
      return 0
    }
    native.getLastError = () => 5
    const { assertPrivateFileWin32 } = await importWithNative(native)
    await expect(assertPrivateFileWin32('secret.env')).rejects.toMatchObject({ code: 'EACCES', path: 'secret.env' })
  })
})

describe('Windows file-security helpers', () => {
  it('reads and installs a protected DACL before replacing the destination', async () => {
    const descriptor = Buffer.from([1, 2, 3, 4])
    const native = successfulNative(descriptor)
    const { copyFileDaclWin32, readFileDaclWin32, replaceFileWin32 } = await importWithNative(native)

    expect(await readFileDaclWin32('source')).toEqual(descriptor)
    await copyFileDaclWin32('source', 'temp')
    expect(native.installed).toEqual([descriptor])
    await replaceFileWin32('target', 'temp')
    expect(native.replacements).toEqual([[toNamespacedPath('target'), toNamespacedPath('temp')]])
  })

  it('maps descriptor-size probe failures to Node-style codes', async () => {
    const cases = [[2, 'ENOENT'], [3, 'ENOENT'], [5, 'EACCES'], [9999, 'EIO']] as const
    for (const [win32Code, code] of cases) {
      const native = successfulNative(Buffer.from([1]))
      native.getFileSecurityW = (_path, _requested, _output, _length, needed) => {
        needed[0] = 0
        return 0
      }
      native.getLastError = () => win32Code
      const { readFileDaclWin32 } = await importWithNative(native)
      await expect(readFileDaclWin32('source')).rejects.toMatchObject({ code, win32Code, path: 'source' })
    }
  })

  it('surfaces a descriptor read failure after the size probe', async () => {
    const native = successfulNative(Buffer.from([1, 2]))
    native.getFileSecurityW = (_path, _requested, _output, _length, needed) => {
      needed[0] = 2
      return 0
    }
    native.getLastError = () => 5
    const { readFileDaclWin32 } = await importWithNative(native)

    await expect(readFileDaclWin32('source')).rejects.toMatchObject({ code: 'EACCES', syscall: 'GetFileSecurityW' })
  })

  it('surfaces DACL installation and replacement failures', async () => {
    const setFailure = successfulNative(Buffer.from([1]))
    setFailure.setFileSecurityW = () => 0
    setFailure.getLastError = () => 5
    const setModule = await importWithNative(setFailure)
    await expect(setModule.copyFileDaclWin32('source', 'temp')).rejects.toMatchObject({
      code: 'EACCES',
      syscall: 'SetFileSecurityW',
      path: 'temp',
    })

    const replaceFailure = successfulNative(Buffer.from([1]))
    replaceFailure.replaceFileW = () => 0
    replaceFailure.getLastError = () => 2
    const replaceModule = await importWithNative(replaceFailure)
    await expect(replaceModule.replaceFileWin32('target', 'temp')).rejects.toMatchObject({
      code: 'ENOENT',
      syscall: 'ReplaceFileW',
      path: 'target',
    })
  })
})
