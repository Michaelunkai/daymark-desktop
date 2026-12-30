import qrcode from 'qrcode-generator'
import { useEffect, useMemo, useState } from 'react'
import { serverAddress } from '../../core/server-address'
import './connection-settings.css'

const isPhoneApp = () => typeof window !== 'undefined' && Boolean(window.DaymarkAndroid)

async function request(syncKey, path, options = {}) {
  const response = await fetch(`${serverAddress()}${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${syncKey}`, ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
  })
  const answer = response.status === 204 ? {} : await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(answer.message ?? 'Daymark could not reach the PC.')
  return answer
}

function PairingCode({ link }) {
  const path = useMemo(() => {
    const code = qrcode(0, 'M')
    code.addData(link)
    code.make()
    const size = code.getModuleCount()
    let cells = ''
    for (let row = 0; row < size; row += 1) {
      for (let column = 0; column < size; column += 1) if (code.isDark(row, column)) cells += `M${column + 2} ${row + 2}h1v1h-1z`
    }
    return { cells, size: size + 4 }
  }, [link])
  return (
    <svg aria-label="Pairing code for the phone camera" className="pairing-code" role="img" shapeRendering="crispEdges" viewBox={`0 0 ${path.size} ${path.size}`}>
      <rect fill="#fff" height={path.size} width={path.size} />
      <path d={path.cells} fill="#000" />
    </svg>
  )
}

function CopyRow({ label, onNotice, value }) {
  return (
    <div className="copy-row">
      <span>
        <small>{label}</small>
        <code>{value}</code>
      </span>
      <button
        className="secondary-button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value)
            onNotice(`${label} copied.`)
          } catch {
            onNotice(value)
          }
        }}
        type="button"
      >
        Copy
      </button>
    </div>
  )
}

/** Connecting phones and AI agents to this workspace. */
export function ConnectionSettings({ onNotice, syncKey }) {
  const [connection, setConnection] = useState(null)
  const [problem, setProblem] = useState('')
  const [password, setPassword] = useState('')
  const [saving, setSaving] = useState(false)

  const refresh = () => request(syncKey, '/api/connection')
    .then((answer) => {
      setConnection(answer)
      setProblem('')
    })
    .catch((error) => setProblem(error.message || 'The PC cannot be reached right now.'))
  useEffect(() => {
    refresh()
  }, [syncKey])

  const hosts = connection?.hosts ?? []
  const pairingLink = `daymark://sync/${syncKey}${hosts.map((host, index) => `${index ? '&' : '?'}host=${encodeURIComponent(host)}`).join('')}`

  const savePassword = async (event) => {
    event.preventDefault()
    setSaving(true)
    try {
      await request(syncKey, '/api/password', { method: 'PUT', body: JSON.stringify({ password }) })
      setPassword('')
      onNotice('Password saved. Agents that were connected have to log in again.')
      await refresh()
    } catch (error) {
      onNotice(error.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <section className="settings-section settings-section--wide">
        <div className="settings-section__heading">
          <div>
            <h3>Connect a phone</h3>
            <p>{isPhoneApp()
              ? 'This phone is connected. To connect another one, open these settings on the PC.'
              : 'Install the Daymark app on the phone, then scan this code with the phone camera.'}</p>
          </div>
        </div>
        {!isPhoneApp() && connection ? (
          <div className="pairing">
            <PairingCode link={pairingLink} />
            <div className="pairing__help">
              <p>The code contains the key to this workspace. Show it only to your own devices.</p>
              {hosts.map((host) => <CopyRow key={host} label={/^http:\/\/100\./.test(host) ? 'PC address (Tailscale, works everywhere)' : 'PC address (home network)'} onNotice={onNotice} value={host.replace('http://', '')} />)}
            </div>
          </div>
        ) : null}
        {problem ? <p className="settings-help" role="status">{problem}</p> : null}
      </section>

      <section className="settings-section settings-section--wide">
        <div className="settings-section__heading">
          <div>
            <h3>Connect AI agents</h3>
            <p>Give an agent the MCP address. It opens a login page in the browser, where you type the connection password once.</p>
          </div>
          <span className={`storage-badge ${connection?.passwordSet ? 'is-ready' : 'is-warning'}`} role="status">
            <span className="storage-badge__dot" />
            {connection?.passwordSet ? 'Password set' : 'No password yet'}
          </span>
        </div>
        {connection?.publicUrl ? <CopyRow label="MCP address, from anywhere (agents in the cloud too)" onNotice={onNotice} value={`${connection.publicUrl}/mcp`} /> : null}
        <CopyRow label="MCP address, on this PC" onNotice={onNotice} value="http://127.0.0.1:18780/mcp" />
        {hosts.filter((host) => /^http:\/\/100\./.test(host)).map((host) => <CopyRow key={host} label="MCP address, on your other Tailscale devices" onNotice={onNotice} value={`${host}/mcp`} />)}
        <form className="connection-password" onSubmit={savePassword}>
          <label className="settings-field">
            <span>
              <strong>{connection?.passwordSet ? 'Change the password' : 'Set the password'}</strong>
              <small>At least 8 characters. It is stored only as a fingerprint, so it cannot be shown again.</small>
            </span>
            <input autoComplete="new-password" minLength={8} onChange={(event) => setPassword(event.target.value)} required type="password" value={password} />
          </label>
          <button className="secondary-button" disabled={saving || password.length < 8} type="submit">Save password</button>
        </form>
        {connection?.agents?.length ? (
          <div aria-label="Connected agents" className="agent-key-list">
            {connection.agents.map((agent) => (
              <div className="agent-key-list__item" key={agent.id}>
                <span>
                  <strong>{agent.name}</strong>
                  <small>Connected {new Date(agent.connectedAt).toLocaleDateString()}</small>
                </span>
                <button className="danger-button" onClick={() => request(syncKey, `/api/connection/agents/${encodeURIComponent(agent.id)}`, { method: 'DELETE' }).then(refresh).catch((error) => onNotice(error.message))} type="button">Disconnect</button>
              </div>
            ))}
          </div>
        ) : null}
      </section>
    </>
  )
}
