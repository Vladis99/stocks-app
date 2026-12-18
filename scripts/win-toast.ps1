# Native Windows toast notification (Windows 10/11 Action Center).
# ASCII-only on purpose: Windows PowerShell 5.1 reads BOM-less files as ANSI,
# and all non-ASCII text (title/message) comes through command-line arguments.
param(
  [Parameter(Mandatory = $true)][string]$Title,
  [Parameter(Mandatory = $false)][string]$Message = '',
  [string]$AppId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
)

$ErrorActionPreference = 'Stop'
try {
  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null

  $xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent(
    [Windows.UI.Notifications.ToastTemplateType]::ToastText02
  )
  $nodes = $xml.GetElementsByTagName('text')
  $nodes.Item(0).AppendChild($xml.CreateTextNode($Title)) | Out-Null
  if ($Message) { $nodes.Item(1).AppendChild($xml.CreateTextNode($Message)) | Out-Null }

  $toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
  $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($AppId)
  $notifier.Show($toast)
  Write-Output ("toast-sent; setting=" + $notifier.Setting)
} catch {
  Write-Error $_.Exception.Message
  exit 1
}
