import { spawnSync } from 'node:child_process';

const prelude = String.raw`$ProgressPreference = 'SilentlyContinue'
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class AgyVault {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct Credential {
        public uint Flags, Type;
        public string TargetName, Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public int CredentialBlobSize;
        public IntPtr CredentialBlob;
        public uint Persist, AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias, UserName;
    }
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
    public static extern bool CredWriteW(ref Credential cred, uint flags);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
    public static extern bool CredReadW(string target, uint type, uint flags, out IntPtr ptr);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
    public static extern bool CredDeleteW(string target, uint type, uint flags);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
    public static extern void CredFree(IntPtr ptr);
    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);
}
'@
$target = $env:AGY_MEMORY_CRED_TARGET
function Save-Key([string]$secret) {
    if (!$secret) { return 'empty' }
    $bytes = [Text.Encoding]::UTF8.GetBytes($secret)
    $ptr = [IntPtr]::Zero
    try {
        $ptr = [Runtime.InteropServices.Marshal]::AllocHGlobal($bytes.Length)
        [Runtime.InteropServices.Marshal]::Copy($bytes, 0, $ptr, $bytes.Length)
        [Array]::Clear($bytes, 0, $bytes.Length)
        $cred = New-Object 'AgyVault+Credential'
        $cred.Type = 1
        $cred.Persist = 2
        $cred.TargetName = $target
        $cred.UserName = 'agy-memory'
        $cred.CredentialBlobSize = $bytes.Length
        $cred.CredentialBlob = $ptr
        if ([AgyVault]::CredWriteW([ref]$cred, 0)) { return 'saved' }
        return 'error'
    } finally {
        [Array]::Clear($bytes, 0, $bytes.Length)
        if ($ptr -ne [IntPtr]::Zero) {
            [Runtime.InteropServices.Marshal]::Copy($bytes, 0, $ptr, $bytes.Length)
            [Runtime.InteropServices.Marshal]::FreeHGlobal($ptr)
        }
    }
}
function Clear-Key {
    if ([AgyVault]::CredDeleteW($target, 1, 0) -or [Runtime.InteropServices.Marshal]::GetLastWin32Error() -eq 1168) { return 'cleared' }
    return 'error'
}
function Get-Key([bool]$contents) {
    $ptr = [IntPtr]::Zero
    if (![AgyVault]::CredReadW($target, 1, 0, [ref]$ptr)) { return }
    try {
        $cred = [Runtime.InteropServices.Marshal]::PtrToStructure($ptr, [type]'AgyVault+Credential')
        if (!$contents) { return ($cred.CredentialBlobSize -gt 0) }
        $bytes = New-Object byte[] $cred.CredentialBlobSize
        try {
            [Runtime.InteropServices.Marshal]::Copy($cred.CredentialBlob, $bytes, 0, $bytes.Length)
            return [Text.Encoding]::UTF8.GetString($bytes)
        } finally { [Array]::Clear($bytes, 0, $bytes.Length) }
    } finally { [AgyVault]::CredFree($ptr) }
}
function Result($action) {
    @{ ok = $action -in @('saved','cleared'); action = $action } | ConvertTo-Json -Compress
}
`;

const dialog = String.raw`
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object Windows.Forms.Form
$form.Text = 'AGY Memory - 填入备用 API Key'
$form.TopMost = $true
$form.StartPosition = 'CenterScreen'
$form.ShowInTaskbar = $true
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.ClientSize = New-Object Drawing.Size(530, 155)
$label = New-Object Windows.Forms.Label
$label.SetBounds(12, 12, 506, 48)
$label.Text = '填入 DeepSeek API Key 后即刻生效（按 codex -> agy -> deepseek 自动顺延）。仅加密存入 Windows 系统凭据库，不保存明文文件，也不会显示任何内容：'
$textBox = New-Object Windows.Forms.TextBox
$textBox.UseSystemPasswordChar = $true
$textBox.Text = ""
$textBox.SetBounds(12, 66, 506, 26)
$form.Controls.AddRange(@($label, $textBox))
function Button($title, $left) {
    $button = New-Object Windows.Forms.Button
    $button.Text = $title
    $button.SetBounds($left, 108, 132, 32)
    $form.Controls.Add($button)
    return $button
}
$save = Button '保存并生效' 100
$clear = Button '清除已有 Key' 242
$cancel = Button '取消' 384
$form.AcceptButton = $save
$form.CancelButton = $cancel
$script:action = 'cancelled'
$save.Add_Click({
    $value = $textBox.Text.Trim()
    $textBox.Clear()
    try { $script:action = Save-Key $value } catch { $script:action = 'error' }
    $form.Close()
})
$clear.Add_Click({
    try { $script:action = Clear-Key } catch { $script:action = 'error' }
    $form.Close()
})
$cancel.Add_Click({ $form.Close() })
$form.Add_Shown({
    [void][AgyVault]::ShowWindow($form.Handle, 9)
    [void][AgyVault]::ShowWindow($form.Handle, 5)
    [void][AgyVault]::SetForegroundWindow($form.Handle)
    $form.Activate()
    [void]$textBox.Focus()
})
$timer = New-Object Windows.Forms.Timer
$timer.Interval = [int]$env:AGY_MEMORY_DIALOG_SECONDS * 1000
$timer.Add_Tick({ $script:action = 'timeout'; $form.Close() })
try {
    $timer.Start()
    [void]$form.ShowDialog()
} finally { $timer.Dispose(); $textBox.Clear(); $form.Dispose() }
Result $script:action`;

function invoke(script, { env = process.env, timeoutSec = 10, deadline = Infinity, input } = {}) {
  if (process.platform !== 'win32') return '';
  const encoded = Buffer.from(prelude + script, 'utf16le').toString('base64');
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Sta', '-EncodedCommand', encoded], {
    env: { ...env, AGY_MEMORY_CRED_TARGET: env.AGY_MEMORY_CRED_TARGET || 'agy-memory:deepseek-api-key',
      AGY_MEMORY_DIALOG_SECONDS: String(timeoutSec) },
    input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
    timeout: Math.max(1, Math.min((timeoutSec + 10) * 1000, deadline - Date.now()))
  });
  return result.status === 0 ? result.stdout.trim() : '';
}
function result(script, options) {
  try { return JSON.parse(invoke(script, options)); }
  catch { return { ok: false, action: 'error' }; }
}
export function hasApiKey(options) {
  return result('@{ hasKey = [bool](Get-Key $false) } | ConvertTo-Json -Compress', options).hasKey === true;
}
export function readApiKey(options) { return invoke('[Console]::Write([string](Get-Key $true))', options); }
export function writeApiKey(secret, options) {
  return result('Result (Save-Key ([Console]::In.ReadToEnd().Trim()))', { ...options, input: secret });
}
export function deleteApiKey(options) { return result('Result (Clear-Key)', options); }
export function promptAndSaveApiKey({ env = process.env, timeoutSec = 120 } = {}) {
  return result(dialog, { env, timeoutSec });
}
