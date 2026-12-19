/**
 * Windows security-descriptor helpers for atomic local-file replacement. Koffi loads lazily so
 * non-Windows processes never open Win32 libraries.
 * @module @deepseek-ai/dsh-fs-local/win32
 */

import { toNamespacedPath } from 'node:path'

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
type GetLastError = () => number

interface Win32Bindings {
  getFileSecurityW: GetFileSecurityW
  setFileSecurityW: SetFileSecurityW
  replaceFileW: ReplaceFileW
  getLastError: GetLastError
}

interface Win32ErrnoException extends NodeJS.ErrnoException {
  win32Code: number
}

const DACL_SECURITY_INFORMATION = 0x00000004
const PROTECTED_DACL_SECURITY_INFORMATION = 0x80000000
const ERROR_FILE_NOT_FOUND = 2
const ERROR_PATH_NOT_FOUND = 3
const ERROR_ACCESS_DENIED = 5

/** Byte offset of the DACL pointer inside a self-relative security descriptor (after Revision, Control, Owner, Group, Sacl). */
const DESCRIPTOR_DACL_OFFSET = 16
/** First ACE's offset inside an ACL (AclRevision, Sbz1, AclSize, AceCount, Sbz2 precede it). */
const ACL_HEADER_SIZE = 8
/** ACE type of an allowed-access entry (a deny entry shares its Mask@4 / inline SID@8 layout but removes access). */
const ACCESS_ALLOWED_ACE_TYPE = 0

/**
 * Access mask bits that let a trustee modify a file or its protection:
 * FILE_WRITE_DATA, FILE_APPEND_DATA, FILE_WRITE_EA, FILE_WRITE_ATTRIBUTES, FILE_DELETE_CHILD,
 * DELETE, WRITE_DAC, WRITE_OWNER, plus the GENERIC_WRITE and GENERIC_ALL aliases a DACL may store verbatim.
 */
const WRITE_ACCESS_MASK = 0x00000002 | 0x00000004 | 0x00000010 | 0x00000100 | 0x00000040
  | 0x00010000 | 0x00040000 | 0x00080000 | 0x40000000 | 0x10000000

/**
 * Well-known principals that stand for "any local account or any caller" and must therefore hold no write
 * access to a private file. Spelled as icacls prints them so the failure reads like the tool's own output.
 */
const BROAD_TRUSTEES: ReadonlyMap<string, string> = new Map([
  ['S-1-1-0', 'Everyone'],
  ['S-1-2-0', 'LOCAL'],
  ['S-1-2-1', 'CONSOLE LOGON'],
  ['S-1-5-2', 'NETWORK'],
  ['S-1-5-4', 'INTERACTIVE'],
  ['S-1-5-7', 'ANONYMOUS LOGON'],
  ['S-1-5-11', 'Authenticated Users'],
  ['S-1-5-32-545', 'Users'],
  ['S-1-5-32-546', 'Guests'],
  ['S-1-5-32-555', 'Remote Desktop Users'],
])

let bindings: Win32Bindings | undefined

async function win32(): Promise<Win32Bindings> {
  if (bindings !== undefined) return bindings
  const koffi = (await import('koffi')).default
  const advapi32 = koffi.load('advapi32.dll')
  const kernel32 = koffi.load('kernel32.dll')
  bindings = {
    getFileSecurityW: advapi32.func('int __stdcall GetFileSecurityW(const char16_t *path, uint32_t requested, void *descriptor, uint32_t length, _Out_ uint32_t *needed)') as GetFileSecurityW,
    setFileSecurityW: advapi32.func('int __stdcall SetFileSecurityW(const char16_t *path, uint32_t information, const void *descriptor)') as SetFileSecurityW,
    replaceFileW: kernel32.func('int __stdcall ReplaceFileW(const char16_t *replaced, const char16_t *replacement, const char16_t *backup, uint32_t flags, void *exclude, void *reserved)') as ReplaceFileW,
    getLastError: kernel32.func('uint32_t __stdcall GetLastError()') as GetLastError,
  }
  return bindings
}

function errnoCode(win32Code: number): string {
  switch (win32Code) {
    case ERROR_FILE_NOT_FOUND:
    case ERROR_PATH_NOT_FOUND:
      return 'ENOENT'
    case ERROR_ACCESS_DENIED:
      return 'EACCES'
    default:
      return 'EIO'
  }
}

function win32Error(syscall: string, win32Code: number, path: string): Win32ErrnoException {
  const code = errnoCode(win32Code)
  const error = new Error(`${syscall} ${code} (Win32 ${win32Code}): ${path}`) as Win32ErrnoException
  error.code = code
  error.errno = win32Code
  error.syscall = syscall
  error.path = path
  error.win32Code = win32Code
  return error
}

/**
 * Read a file's self-relative DACL security descriptor.
 * @param path - existing file whose DACL is read.
 * @returns a descriptor buffer accepted by `SetFileSecurityW`.
 */
export async function readFileDaclWin32(path: string): Promise<Buffer> {
  const api = await win32()
  const nativePath = toNamespacedPath(path)
  const needed: [number] = [0]
  api.getFileSecurityW(nativePath, DACL_SECURITY_INFORMATION, null, 0, needed)
  if (needed[0] === 0) throw win32Error('GetFileSecurityW', api.getLastError(), path)

  const descriptor = Buffer.alloc(needed[0])
  if (api.getFileSecurityW(nativePath, DACL_SECURITY_INFORMATION, descriptor, descriptor.length, needed) === 0) {
    throw win32Error('GetFileSecurityW', api.getLastError(), path)
  }
  return descriptor.subarray(0, needed[0])
}

/**
 * Render the inline SID of an ACE as its string form (`S-1-5-21-...`). The SID starts at the ACE's
 * `aceOffset` and is Revision@0, SubAuthorityCount@1, 6 big-endian authority bytes@2, then uint32
 * sub-authorities@8.
 * @param descriptor - the self-relative security descriptor.
 * @param aceOffset - byte offset of the SID inside `descriptor`.
 * @returns the SID string, or undefined when the declared sub-authority count overruns the descriptor.
 */
function sidStringAt(descriptor: Buffer, aceOffset: number): string | undefined {
  const count = descriptor.readUInt8(aceOffset + 1)
  if (aceOffset + 8 + count * 4 > descriptor.length) return undefined
  // The authority is 6 bytes but values above 2^32 only exist for SIDs no Windows principal uses here.
  const authority = descriptor.readUInt32BE(aceOffset + 4)
  const parts = [`S-${descriptor.readUInt8(aceOffset)}`, String(authority)]
  for (let index = 0; index < count; index++) parts.push(String(descriptor.readUInt32LE(aceOffset + 8 + index * 4)))
  return parts.join('-')
}

/**
 * Assert that a file's DACL grants no write access to a broad trustee (Everyone, Users,
 * Authenticated Users, INTERACTIVE, ...), so its inherited protection is not the only thing keeping
 * other local accounts from reading or replacing it.
 *
 * Read-only: the DACL is read through {@link readFileDaclWin32} and never modified. Only allow ACEs
 * naming a {@link BROAD_TRUSTEES} principal with any {@link WRITE_ACCESS_MASK} bit are rejected;
 * denials, owner/Administrators/SYSTEM grants and unrelated capability SIDs pass. This is a coarse
 * check, not a full access evaluation: it does not resolve group membership or inherited deny ordering.
 *
 * Windows only in effect: it inspects a DACL, which is the mechanism protecting files on Windows
 * (POSIX callers check mode bits instead).
 * @param path - existing file whose DACL is checked.
 * @throws Error naming the offending trustees and the `icacls` command that removes their inheritance.
 */
export async function assertPrivateFileWin32(path: string): Promise<void> {
  const descriptor = await readFileDaclWin32(path)
  const offenders = new Set<string>()
  const daclOffset = descriptor.readUInt32LE(DESCRIPTOR_DACL_OFFSET)
  if (daclOffset !== 0) {
    const aclSize = descriptor.readUInt16LE(daclOffset + 2)
    const aceCount = descriptor.readUInt16LE(daclOffset + 4)
    const end = Math.min(daclOffset + aclSize, descriptor.length)
    let offset = daclOffset + ACL_HEADER_SIZE
    for (let index = 0; index < aceCount && offset + ACL_HEADER_SIZE <= end; index++) {
      const aceSize = descriptor.readUInt16LE(offset + 2)
      if (aceSize < ACL_HEADER_SIZE || offset + aceSize > end) break
      const aceType = descriptor.readUInt8(offset)
      const mask = descriptor.readUInt32LE(offset + 4)
      if (aceType === ACCESS_ALLOWED_ACE_TYPE && (mask & WRITE_ACCESS_MASK) !== 0) {
        const sid = sidStringAt(descriptor, offset + 8)
        const name = sid === undefined ? undefined : BROAD_TRUSTEES.get(sid)
        if (name !== undefined) offenders.add(name)
      }
      offset += aceSize
    }
  }
  if (offenders.size === 0) return
  const names = [...offenders].join(', ')
  // /inheritance:r drops inherited entries, /grant:r restores the owner, /remove:g drops explicit broad
  // ones (/grant:r alone leaves an explicitly granted Authenticated Users ACE in place).
  throw new Error(
    `file is writable beyond its owner (DACL grants write to ${names}): ${path};`
    + ` run "icacls \\"${path}\\" /inheritance:r /grant:r \\"%USERNAME%:(F)\\"`
    + ' /remove:g *S-1-1-0 *S-1-2-0 *S-1-5-11 *S-1-5-4 *S-1-5-32-545" to restrict it to you',
  )
}

/**
 * Copy an existing file's DACL onto another file and protect it from staging-parent inheritance.
 * The destination must still be empty when confidentiality depends on this call.
 * @param source - existing file whose DACL is copied.
 * @param destination - existing file that receives the protected DACL.
 */
export async function copyFileDaclWin32(source: string, destination: string): Promise<void> {
  const descriptor = await readFileDaclWin32(source)
  const api = await win32()
  const information = (DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION) >>> 0
  if (api.setFileSecurityW(toNamespacedPath(destination), information, descriptor) === 0) {
    throw win32Error('SetFileSecurityW', api.getLastError(), destination)
  }
}

/**
 * Replace a Windows file while preserving the replaced file's ACL and other replace metadata.
 * @param replaced - existing destination file.
 * @param replacement - closed staging file on the same volume.
 */
export async function replaceFileWin32(replaced: string, replacement: string): Promise<void> {
  const api = await win32()
  if (api.replaceFileW(
    toNamespacedPath(replaced),
    toNamespacedPath(replacement),
    null,
    0,
    null,
    null,
  ) === 0) {
    throw win32Error('ReplaceFileW', api.getLastError(), replaced)
  }
}
