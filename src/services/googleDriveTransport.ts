import { GoogleDriveError, type GoogleDriveErrorKind } from './googleDriveErrors'

const DRIVE_API = 'https://www.googleapis.com/drive/v3'
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3'
const MULTIPART_BOUNDARY = 'cashtrack_backup_boundary'

export interface DriveFile {
  id: string
  name: string
  mimeType?: string
  modifiedTime?: string
  size?: string
  appProperties?: Record<string, string>
}

export interface DriveFileMetadata {
  name: string
  mimeType: string
  parents?: string[]
  appProperties?: Record<string, string>
}

export interface GoogleDriveTransport {
  listFiles(accessToken: string, query: string): Promise<DriveFile[]>
  createFolder(accessToken: string, name: string): Promise<DriveFile>
  createFile(accessToken: string, metadata: DriveFileMetadata, content: string): Promise<DriveFile>
  updateFile(accessToken: string, id: string, metadata: DriveFileMetadata, content: string): Promise<DriveFile>
  getFile(accessToken: string, id: string): Promise<DriveFile>
  downloadFile(accessToken: string, id: string): Promise<unknown>
  trashFile(accessToken: string, id: string): Promise<void>
}

interface DriveErrorBody {
  error?: {
    message?: string
    errors?: { reason?: string }[]
  }
}

function classifyHttpError(status: number, body: DriveErrorBody): GoogleDriveErrorKind {
  const reason = body.error?.errors?.[0]?.reason?.toLowerCase() ?? ''
  if (status === 401 || (status === 403 && !/quota|limit|ratelimit|user.?rate/i.test(reason))) return 'auth'
  if (status === 429 || (status === 403 && /quota|limit|ratelimit|user.?rate/i.test(reason))) return 'quota'
  if (status >= 500) return 'network'
  return 'other'
}

function multipartBody(metadata: DriveFileMetadata, content: string): string {
  return `--${MULTIPART_BOUNDARY}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${MULTIPART_BOUNDARY}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${content}\r\n--${MULTIPART_BOUNDARY}--`
}

export function createGoogleDriveTransport(fetcher: typeof fetch = fetch): GoogleDriveTransport {
  async function request(url: string, accessToken: string, init: RequestInit = {}): Promise<Response> {
    let response: Response
    try {
      response = await fetcher(url, {
        ...init,
        headers: {
          ...init.headers,
          Authorization: `Bearer ${accessToken}`,
        },
      })
    } catch (error) {
      throw new GoogleDriveError('network', 'Google Drive could not be reached', undefined, { cause: error })
    }

    if (!response.ok) {
      const responseText = await response.text()
      let body: DriveErrorBody = {}
      if (responseText) {
        try {
          body = JSON.parse(responseText) as DriveErrorBody
        } catch {
          body = {}
        }
      }
      const kind = classifyHttpError(response.status, body)
      const message = body.error?.message ?? `Google Drive request failed (${response.status})`
      throw new GoogleDriveError(kind, message, response.status)
    }
    return response
  }

  async function readJson<T>(response: Response): Promise<T> {
    try {
      return await response.json() as T
    } catch (error) {
      throw new GoogleDriveError('other', 'Google Drive returned an invalid response', undefined, { cause: error })
    }
  }

  return {
    async listFiles(accessToken, query) {
      const files: DriveFile[] = []
      let pageToken: string | undefined
      do {
        const params = new URLSearchParams({
          q: query,
          pageSize: '1000',
          fields: 'nextPageToken,files(id,name,mimeType,modifiedTime,size,appProperties)',
        })
        if (pageToken) params.set('pageToken', pageToken)
        const page = await readJson<{ files?: DriveFile[]; nextPageToken?: string }>(
          await request(`${DRIVE_API}/files?${params}`, accessToken),
        )
        files.push(...(page.files ?? []))
        pageToken = page.nextPageToken
      } while (pageToken)
      return files
    },

    async createFolder(accessToken, name) {
      const response = await request(`${DRIVE_API}/files?fields=id,name,mimeType`, accessToken, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder' }),
      })
      return readJson<DriveFile>(response)
    },

    async createFile(accessToken, metadata, content) {
      const response = await request(`${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=id,name,mimeType,modifiedTime,size,appProperties`, accessToken, {
        method: 'POST',
        headers: { 'Content-Type': `multipart/related; boundary=${MULTIPART_BOUNDARY}` },
        body: multipartBody(metadata, content),
      })
      return readJson<DriveFile>(response)
    },

    async updateFile(accessToken, id, metadata, content) {
      const response = await request(`${DRIVE_UPLOAD_API}/files/${encodeURIComponent(id)}?uploadType=multipart&fields=id,name,mimeType,modifiedTime,size,appProperties`, accessToken, {
        method: 'PATCH',
        headers: { 'Content-Type': `multipart/related; boundary=${MULTIPART_BOUNDARY}` },
        body: multipartBody(metadata, content),
      })
      return readJson<DriveFile>(response)
    },

    async getFile(accessToken, id) {
      const params = new URLSearchParams({ fields: 'id,name,mimeType,modifiedTime,size,appProperties' })
      return readJson<DriveFile>(await request(`${DRIVE_API}/files/${encodeURIComponent(id)}?${params}`, accessToken))
    },

    async downloadFile(accessToken, id) {
      return readJson<unknown>(await request(`${DRIVE_API}/files/${encodeURIComponent(id)}?alt=media`, accessToken))
    },

    async trashFile(accessToken, id) {
      await request(`${DRIVE_API}/files/${encodeURIComponent(id)}?fields=id,trashed`, accessToken, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trashed: true }),
      })
    },
  }
}

export const googleDriveTransport = createGoogleDriveTransport()
