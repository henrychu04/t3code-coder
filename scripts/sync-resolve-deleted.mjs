// Resolves an upstream merge's modify/delete conflicts for surfaces T3 Coder does not carry.
//
// Run after `git merge <upstream sha>` stops with conflicts (see docs/internals/sync.md). A
// conflict is resolved with `git rm` only when the fork deleted the file, upstream modified it,
// and the path falls under DELETED_PATHS. Content conflicts and every other path are listed for a
// human to decide. Upstream files added under DELETED_PATHS are listed too, never removed; those
// a carried file imports are listed apart as keep candidates.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import * as NodePath from "node:path";

// A trailing `/` names a directory. A RegExp matches whole paths. Any other entry names one file
// and its siblings that share the stem (`project/http.ts` also covers `project/http.test.ts`). Derived from
// `git diff --name-status <merge-base> origin/coder-only | grep ^D`.
const DELETED_PATHS = {
  "7a598f56cb sync": [
    "apps/server/src/provider/managedRelease.ts",
    "apps/server/src/rpcFrameSocket.ts",
    "apps/web/src/components/settings/PhoneAlertHoldSetting.tsx",
    "apps/web/src/lib/ipcError.ts",
    "packages/client-runtime/src/appCommit.ts",
    "packages/client-runtime/src/connection/headerAddressStore.ts",
    "packages/client-runtime/src/environment/endpoint.ts",
    "packages/client-runtime/src/phoneAlertHold.ts",
    "packages/client-runtime/src/platform/homeShellRow.ts",
    "packages/client-runtime/src/platform/launchQuiet.ts",
    "packages/client-runtime/src/platform/runEach.ts",
    "packages/client-runtime/src/settingsSaveQueue.test.ts",
    "packages/client-runtime/src/sourceControlWriting.test.ts",
    "packages/client-runtime/src/state/groupedUpdates.ts",
    "packages/client-runtime/src/state/shell.test.ts",
  ],
  "2962e95827 sync": [
    "apps/web/src/components/chat/attachStoredVoiceRecording.ts",
    "packages/client-runtime/src/appLinks.ts",
    "packages/client-runtime/src/browserAddressEdit.ts",
    "packages/client-runtime/src/changeRequestRoutes.ts",
    "packages/client-runtime/src/cloudEnvironmentPresentation.ts",
    "packages/client-runtime/src/diffColors.ts",
    "packages/client-runtime/src/environmentEditing.ts",
    "packages/client-runtime/src/environmentIdentity.test.ts",
    "packages/client-runtime/src/environmentPage.ts",
    "packages/client-runtime/src/issueTrackerHosts.ts",
    "packages/client-runtime/src/linkForm.ts",
    "packages/client-runtime/src/pullRequestRoutingOptions.ts",
    "packages/client-runtime/src/refreshProviders.ts",
    "packages/client-runtime/src/settingSwitch.ts",
    "packages/client-runtime/src/settingsModels.test.ts",
    "packages/client-runtime/src/settingsText.ts",
    "packages/client-runtime/src/settingsTextDrafts.ts",
    "packages/client-runtime/src/sharedThreads.ts",
    "packages/client-runtime/src/sourceControlAccounts.ts",
    "packages/client-runtime/src/sourceControlCredentials.ts",
    "packages/client-runtime/src/sourceControlHosts.ts",
    "packages/client-runtime/src/state/environmentQueries.ts",
    "packages/client-runtime/src/state/threadLinks.ts",
    "packages/client-runtime/src/themeEditor.test.ts",
    "packages/client-runtime/src/updateServers.ts",
    "packages/client-runtime/src/versionControl.ts",
    "packages/client-runtime/src/versionControlIcons.ts",
    "packages/contracts/src/rpc.test.ts",
    "packages/provider-acp/src/server/SharedAcpProcess.ts",
    "patches/@e2e-dev__core@0.24.0.patch",
    "patches/expo-document-picker@58.0.5.patch",
    "patches/playwright-core@1.64.1.patch",
    "scripts/vite.config.ts",
  ],
  "baf86b3537 sync": [
    "apps/server/src/process/WatchWorker.ts",
    "apps/server/src/process/watch.raw.cjs",
    "apps/web/src/components/chat/useCodexCliNotice.tsx",
    "apps/web/src/components/settings/CodexCliSwitch.tsx",
    "apps/web/src/components/settings/codexCliSwitchCopy.ts",
    "packages/client-runtime/src/codexCliSwitch.ts",
    "packages/client-runtime/src/colorPicker.ts",
    "packages/client-runtime/src/connection/backgroundUse.ts",
    "packages/client-runtime/src/processSignal.ts",
    "packages/shared/src/codexArtifactTemplatesMarkdown.ts",
  ],
  "f6e88cec57 sync": [
    "packages/source-control-bitbucket-data-center/",
    // T3 Code Wrapped.
    "apps/server/src/wrapped/",
    "apps/web/src/components/wrapped/",
    "apps/web/src/routes/wrapped.tsx",
    /^apps\/web\/src\/state\/wrapped(?:Notice)?\./,
    /^packages\/client-runtime\/src\/state\/wrapped/,
    "packages/contracts/src/wrapped.ts",
    /^packages\/shared\/src\/wrapped/,
    "scripts/generate-mobile-wrapped.ts",
    // GitHub Copilot's sign-in, usage, and plan limits; its driver is carried.
    /^packages\/provider-copilot\/src\/server\/(?:auth|mcpSignIn|usage|usageLimits)\./,
    // Provider settings' environment variables section, and sharing and access.
    "apps/web/src/components/settings/ProviderEnvironmentSection.tsx",
    "apps/web/src/components/settings/ProviderEnvironmentSection.browser.test.tsx",
    "apps/web/src/components/settings/AccessSettingsSection.tsx",
    "apps/web/src/components/settings/SettingsItemRow.tsx",
    "apps/web/src/components/settings/accessEnvironments.ts",
    "apps/web/src/hooks/useFinishedToast.ts",
    // Client-runtime modules that only the mobile app or a cut settings page reads.
    /^packages\/client-runtime\/src\/(?:accessSettings|cloudLink|createdPairingLinks|groupedRowDrag|machineSymbols|modelOptionMemory|providerEnvironmentVariables|providerSignIn|scopedChoice|scopedSwitch|t3ConnectState|textGenerators|threadMessageJump|usageSources)\./,
    /^packages\/(?:effect-acp|provider-acp|provider-copilot|provider-pi|provider-testing)\/vite\.config\.ts$/,
  ],
  "7278b14c95 sync": [
    "apps/server/scripts/fetch-expo-schema.ts",
    "apps/server/scripts/t3-sqlite-state.ts",
    "apps/server/src/cliAuthFormat.ts",
    "apps/server/src/mcp/CommandRelay.test.ts",
    "apps/server/src/mcp/CommandRelay.ts",
    "apps/server/src/mcp/StdioCatalog.ts",
    "apps/server/src/observability/Attributes.ts",
    "apps/server/src/observability/OtlpEndpointCheck.ts",
    "apps/server/src/orchestration-v2/Orchestrator.pull-request-fold.test.ts",
    "apps/server/src/project/threadWorkspaceRoot.ts",
    "apps/server/src/provider/CodexManagedHome.ts",
    "apps/server/src/provider/OpenCode2Client.events.test.ts",
    "apps/server/src/secrets/SecretCheck.ts",
    "apps/server/src/textGeneration/OpenCode2TextGeneration.fixture.ts",
    "apps/web/src/components/ManagedPolicy.tsx",
    "apps/web/src/components/SourceControlAppAccessNotice.tsx",
    "apps/web/src/components/chat/ChatGptSharingControl.tsx",
    "apps/web/src/components/chat/guestShareAvailability.ts",
    "apps/web/src/components/chat/useComposerImageGroups.ts",
    "apps/web/src/components/settings/AccessClientsSettings.tsx",
    "apps/web/src/components/settings/AccessRevokeDialog.tsx",
    "apps/web/src/components/settings/ChatGptAccountPicker.tsx",
    "apps/web/src/components/settings/LinkAccessPicker.tsx",
    "apps/web/src/components/settings/ProcessSignalActions.tsx",
    "apps/web/src/components/settings/SnapShotSetupDialog.tsx",
    "apps/web/src/components/ui/table.tsx",
    "apps/web/src/connection/runtime.browser.test.ts",
    "apps/web/src/connection/useDesktopLocalBootstraps.ts",
    "apps/web/src/desktopAppActivation.ts",
    "apps/web/src/hooks/useLoadBalancedEnvironment.ts",
    "apps/web/src/lib/desktopSnapShot.ts",
    "apps/web/src/lib/previewAnnotation.ts",
    "apps/web/src/lib/snapShotSound.ts",
    "apps/web/src/lib/snapShotSource.ts",
    "apps/web/src/state/peerPairingCode.ts",
    "packages/client-runtime/src/accessMatrix.test.ts",
    "packages/client-runtime/src/accessMatrix.ts",
    "packages/client-runtime/src/acpAgents.ts",
    "packages/client-runtime/src/appStore.test.ts",
    "packages/client-runtime/src/appStore.ts",
    "packages/client-runtime/src/chatGptAccounts.ts",
    "packages/client-runtime/src/connection/pullRequestRoutingPermissions.ts",
    "packages/client-runtime/src/environmentAccess.test.ts",
    "packages/client-runtime/src/environmentAccess.ts",
    "packages/client-runtime/src/environmentForm.ts",
    "packages/client-runtime/src/environmentMatrix.ts",
    "packages/client-runtime/src/load-balancing.ts",
    "packages/client-runtime/src/newProvider.test.ts",
    "packages/client-runtime/src/providerInstall.test.ts",
    "packages/client-runtime/src/providerInstall.ts",
    "packages/client-runtime/src/providerPageText.ts",
    "packages/client-runtime/src/providersMatrix.test.ts",
    "packages/client-runtime/src/providersMatrix.ts",
    "packages/client-runtime/src/pullRequestAgentTasks.test.ts",
    "packages/client-runtime/src/pullRequestAgentTasks.ts",
    "packages/client-runtime/src/qrCodePath.ts",
    "packages/client-runtime/src/state/outdatedServerUpdate.ts",
    "packages/client-runtime/src/state/shellCommands.ts",
    "packages/client-runtime/src/state/threadOutbox.ts",
    "packages/client-runtime/src/state/threadTranscriptHttp.ts",
    "packages/client-runtime/src/toolsMatrix.test.ts",
    "packages/client-runtime/src/toolsMatrix.ts",
    "packages/shared/src/advertisedEndpoint.ts",
    "packages/shared/src/codexAuthHandoff.ts",
    "packages/shared/src/triagePrompt.ts",
    "scripts/export-brand-icons.ts",
    "scripts/lib/dev-share.ts",
    "scripts/lib/windows-jsign.ts",
    "scripts/merge-release-update-manifests.ts",
    "scripts/merge-update-manifests.ts",
    "scripts/resolve-nightly-release.ts",
    "scripts/update-release-package-versions.ts",
    "scripts/verify-windows-desktop-artifact.ts",
  ],
  "7b52a9bfdb cuts": [
    "apps/server/src/httpClientErrors.ts",
    "apps/server/src/provider/CodexAuthCallbackPage.ts",
    "apps/server/src/provider/codexAuthCallback.raw.html",
    "apps/server/src/startup.raw.html",
    "apps/web/src/lib/snapShotAnimation.ts",
    "docs/internals/18_client-parity.md",
    "packages/client-runtime/src/hostStorage.ts",
    "packages/client-runtime/src/hostStorage.test.ts",
    "packages/client-runtime/src/speechModelSearch.ts",
    "packages/client-runtime/src/state/assetImageCacheKey.ts",
    "packages/shared/src/m4a.ts",
    "packages/shared/src/usageFormat.test.ts",
  ],
  // Auth and pairing: Coder owns authentication; no sessions, pairing, OAuth, DPoP, or scopes.
  // The server's auth/ keeps only ServerSecretStore, utils, and serverInternalPaths (which carried
  // file readers import); a modify/delete cannot name them.
  "auth and pairing": [
    "packages/client-runtime/src/state/environmentHttpAuth.ts",
    "packages/client-runtime/src/connection/errors.test.ts",
    "packages/shared/src/desktopBootstrapToken.ts",
    "apps/web/src/components/settings/SavedEnvironmentRows.tsx",
    "apps/web/src/components/settings/AuthorizedClientsSettings.tsx",
    "packages/client-runtime/src/connection/diagnosis.ts",
    "apps/web/src/components/settings/useHostConnectionChecks.ts",
    "apps/server/src/auth/",
    "apps/web/src/components/settings/SessionPermissions.tsx",
    "apps/server/src/persistence/AuthPairingLinks.ts",
    "apps/server/src/persistence/AuthSessions.ts",
    "apps/server/src/startupAccess.ts",
    "apps/web/src/components/auth/",
    "apps/web/src/hostedPairing.ts",
    "apps/web/src/routes/connect-agent.tsx",
    "apps/web/src/routes/connect.tsx",
    "apps/web/src/routes/pair.tsx",
    "apps/web/src/state/auth.ts",
    "packages/client-runtime/src/authorization/",
    "packages/client-runtime/src/state/auth.ts",
    "packages/shared/src/authScopeOptions.ts",
    "packages/shared/src/connectAuth.ts",
    "packages/shared/src/dpop.ts",
    "packages/shared/src/dpopCommon.ts",
    "packages/shared/src/oauthScope.ts",
  ],
  // Preview and browser: no in-app browser, preview panel, or headless browser automation.
  // web's browser/ keeps only useOpenInSystemBrowser.ts (#44452), useOpenLink.ts, and webUrl.ts
  // (#36392), and components/preview/ only the panel shell, the resize handle, and thumb-button
  // handling (#30882). The server's preview/ keeps PortScanner.ts and its worker for port discovery,
  // and the preview state modules keep only its atoms and loopback checks.
  "preview and browser": [
    "apps/server/src/mcp/PreviewAutomationBroker.ts",
    "apps/server/src/htmlRender/headlessChrome.ts",
    "apps/server/src/htmlRender/HtmlRender.test.ts",
    "apps/server/src/mcp/toolkits/preview/",
    "apps/server/src/mcp/toolkits/previewControls/",
    /^apps\/server\/src\/preview\/(?!PortScanner\.|procSocketOwners\.)/,
    /^apps\/web\/src\/browser\/(?!useOpenInSystemBrowser\.ts$|useOpenLink\.ts$|webUrl\.ts$)/,
    "apps/web/src/components/preview/",
    "apps/web/src/components/settings/IntegrationsSettings.tsx",
    "apps/web/src/previewMiniPlayerStore.ts",
    "apps/web/src/previewStateStore.ts",
    "apps/web/src/state/previewStream.ts",
    "packages/client-runtime/src/preview/serverBrowserStream.test.ts",
    "packages/client-runtime/src/preview/serverBrowserStream.ts",
    "packages/shared/src/preview.test.ts",
    "packages/shared/src/previewViewport.ts",
  ],
  // Device: no device hosts, device hub, or agent device shim.
  device: [
    "packages/client-runtime/src/state/deviceHubAccess.ts",
    "apps/server/src/device/",
    "apps/server/src/mcp/McpDeviceToolkit.test.ts",
    "apps/server/src/mcp/toolkits/device/",
    "apps/web/src/components/device/",
    "apps/web/src/components/settings/EasDeviceHostEditor.tsx",
    "apps/web/src/components/settings/easDeviceHostsSettings.logic.ts",
    "apps/web/src/state/device.ts",
    "docs/user/devices.md",
    "packages/contracts/src/device.test.ts",
    "packages/client-runtime/src/device/",
    "packages/client-runtime/src/state/device.ts",
  ],
  // HTTP routes and assets: the helper serves stdio RPC; its only HTTP route is the signed asset
  // route in http.ts, which assets/ backs, so both stay. No native app icons or credentialed
  // source-control media.
  "HTTP routes and assets": [
    "apps/server/src/assets/NativeAppIconResolver.ts",
    "apps/server/src/httpCors.ts",
    "apps/server/src/mcp/McpHttpServer.ts",
    "apps/server/src/mcp/OrchestratorMcpToolkit.integration.test.ts",
    "apps/server/src/orchestration-v2/http.ts",
    "apps/server/src/project/http.ts",
    "apps/server/src/pullRequest/http.ts",
    "apps/server/src/scheduledTasks/webhookRoute.ts",
    "packages/client-runtime/src/rpc/http.ts",
    "packages/contracts/src/environmentHttp.ts",
    // Socket frame parts (#23758) split frames on upstream's /ws upgrade; the gateway forwards
    // whole helper stdio frames.
    "packages/shared/src/socketFrameParts.ts",
  ],
  // Hosted source-control providers: GitLab is the only one carried.
  "Forgejo, GitHub, Azure DevOps, Bitbucket, and GitCafe packages": [
    "packages/source-control-azure-devops/",
    "packages/source-control-bitbucket/",
    "packages/source-control-forgejo/",
    "packages/source-control-gitcafe/",
    "packages/source-control-github/",
    "apps/server/src/sourceControl/SourceControlSignIn.ts",
    "apps/web/src/components/settings/SourceControlHostSettings.tsx",
  ],
  // Other provider packages: Codex, Claude Code, GitHub Copilot, Pi, and Kilo Code are the only
  // providers.
  "other provider packages": [
    "apps/server/src/provider/Drivers/antigravityUsageReader.ts",
    "apps/server/src/orchestration-v2/Adapters/OpenCode2Adapter.testkit.ts",
    "apps/server/src/provider/AntigravityAuth.ts",
    "apps/server/src/provider/Drivers/AntigravityUsage.ts",
    "apps/server/src/provider/antigravityAuthSupport.ts",
    "apps/server/scripts/record-fx-acp-replay-fixture.ts",
    "apps/server/src/orchestration-v2/Adapters/AcpAdapter.test.ts",
    "apps/server/src/orchestration-v2/Adapters/FxAdapter.ts",
    "apps/server/src/orchestration-v2/Adapters/AntigravityAdapter.ts",
    "apps/server/src/provider/AntigravityInstallation.ts",
    "apps/server/src/provider/AntigravityProvider.ts",
    "apps/server/src/provider/Drivers/AntigravityDriver.ts",
    "apps/server/src/textGeneration/AntigravityTextGeneration.ts",
    "docs/user/providers-antigravity.md",
    "apps/server/src/provider/acp/",
    "packages/provider-cursor/",
    /^patches\/@cursor__sdk@/,
    "packages/provider-fx/",
    "packages/provider-muse/",
    "packages/provider-opencode/",
    // Kiro (#14693): its package, replay recorder, adapter and provider tests, and guide.
    "packages/provider-kiro/",
    "apps/server/scripts/record-kiro-acp-replay-fixture.ts",
    "apps/server/src/orchestration-v2/Adapters/KiroAdapter.test.ts",
    "apps/server/src/orchestration-v2/Adapters/KiroAdapter.testkit.ts",
    "apps/server/src/provider/KiroProvider.test.ts",
    "docs/user/providers-kiro.md",
    // Their orchestrator replay fixtures: whole fixture directories, transcripts and assertions
    // in shared fixture directories (except the three the ACP Registry entries reuse), and
    // per-driver test files.
    /^apps\/server\/testkit\/fixtures\/(?:fx|grok|kiro|muse|opencode|skill_invocation)[^/]*\//,
    /^apps\/server\/testkit\/fixtures\/(?!message_steering\/grok_output\.ts$|todo_list\/grok_output\.ts$|tool_call_read_only\/cursor_output\.ts$)[^/]+\/(?:cursor|fx|grok|kiro|muse|opencode)_[^/]+$/,
    "apps/server/src/orchestration-v2/Adapters/OpenCode2Adapter.test.ts",
    "apps/server/src/textGeneration/OpenCode2TextGeneration.test.ts",
    "apps/server/src/provider/antigravityUsageLimits.ts",
    // Antigravity subagent child work (#28629): the native child work query and its dialog.
    "apps/server/src/orchestration-v2/NativeChildWorkQuery.ts",
    "apps/web/src/components/chat/NativeChildWorkDialog.tsx",
  ],
  // Kilo Code runs upstream's ACP Registry driver from its local command only: no registry
  // installs, agent sign-in, per-agent flavors, or native protocol logging.
  "ACP Registry surfaces": [
    "docs/user/providers-acp.md",
    "packages/provider-acp-registry/src/server/auth.ts",
    "packages/provider-acp-registry/src/server/authenticationState.ts",
    "packages/provider-acp-registry/src/server/copilotAcp.ts",
    "packages/provider-acp-registry/src/server/devinAcp.ts",
    "packages/provider-acp-registry/src/server/testing/",
    "packages/provider-acp/src/server/nativeLogging.ts",
    "apps/server/src/mcp/AcpMcpStdioBridge.ts",
  ],
  // Desktop: no Electron app, local primary environment, desktop updates, OS permission
  // checklist, native helpers, or packaging.
  desktop: [
    "apps/web/src/lib/desktopPasteAsText.ts",
    // Desktop folder path lookup for dropped and pasted folders.
    "apps/web/src/components/chat/folderDrop.ts",
    // Client activity leases; the helper's background policy always allows work.
    "apps/web/src/lib/backgroundActivityReporter.ts",
    "apps/web/src/components/ThreadNotificationCoordinator.badge.browser.test.ts",
    "patches/app-builder-lib@26.16.1.patch",
    "apps/desktop/",
    "apps/server/src/desktopUpdate/",
    "apps/web/src/components/desktop/",
    "apps/web/src/components/chat/OpenInPicker.tsx",
    "apps/web/src/components/chat/OpenInPicker.browser.test.tsx",
    "apps/web/src/components/chat/OpenInPickerShortcut.ts",
    "apps/web/src/components/permissions/",
    "apps/web/src/environments/",
    "assets/",
    "native/",
    "packages/contracts/src/ipc.ts",
    "packaging/",
    "packages/shared/src/desktopAppControl.ts",
    "scripts/apply-web-brand-assets.ts",
    "scripts/build-desktop-artifact.ts",
    "scripts/fixtures/desktop-launch/",
    // The desktop build's server bytecode cache (#28572).
    "scripts/lib/server-compile-cache.ts",
    "scripts/lib/server-compile-cache.test.ts",
    "scripts/prepare-server-compile-cache.cjs",
  ],
  // Mobile: no mobile app.
  mobile: [
    "apps/mobile/",
    // The Nitro port of the mobile app (#49141) and its Nitro UI patches.
    "apps/mobile-nitro/",
    /^patches\/nitro-ui-/,
    // Mobile-only native module patches (c0b67b7631 sync: Expo SDK 58 and React Native bumps).
    // `@legendapp/list` is carried since 3.9.0 (#42513), whose patch covers the web build too.
    /^patches\/(?:@clerk__expo-native-components|@expo__ui|expo-audio|expo-modules-core|expo-network|expo-sharing|expo-video|expo-widgets|gt-react-native|react-native-gesture-handler|react-native-keyboard-controller|react-native-reanimated|react-native-svg|react-native-pdf-jsi)@/,
  ],
  // Labs MCP gateway (#47943) and MCP sign-in: T3 never serves MCP servers to agents (AGENTS.md
  // boundary 6) and holds no OAuth sign-in for them; Settings → Tools (#47948) is carried without it.
  "mcp gateway": [
    "apps/server/src/mcp/McpClientOAuth.ts",
    "apps/server/src/mcp/McpGateway.ts",
    "apps/server/src/mcp/McpGatewayHttp.ts",
    "apps/server/src/mcp/McpSignInNotices.ts",
    "apps/server/src/mcp/mcpGatewayPolicy.ts",
    "apps/web/src/components/chat/McpSignInCard.tsx",
    "apps/web/src/components/chat/McpSignInDialog.tsx",
    // Transcript server icons, which upstream asks for only with the gateway on.
    "apps/web/src/components/chat/McpServerIconsContext.tsx",
    "packages/client-runtime/src/state/mcpGatewayRevision.ts",
  ],
  // Read-aloud speech playback (#35910): native audio library and model downloads.
  "read aloud": ["packages/audio-cpp/"],
  // Hosted web: no hosted app, cloud accounts, marketing site, or welcome onboarding.
  "hosted web": [
    "apps/web/src/cloud/",
    "packages/contracts/src/desktopBrowser.ts",
    /^patches\/react-native-image-viewing@/,
    "scripts/mobile-e2e/",
    "apps/web/vercel.ts",
    // Mobile app links for copied thread links (#29815).
    "apps/web/public/.well-known/",
    /^docs\/internals\/images\/mobile-/,
    "apps/web/src/components/promptLinks/",
    "packages/shared/src/promptLinks.ts",
    "docs/user/prompt-links.md",
    "packages/client-runtime/src/voice-input/",
    "packages/contracts/src/desktopBootstrap.ts",
    /^patches\/expo-audio@/,
    "scripts/mobile-behavior/",
    "scripts/mobile-native-client.ts",
    "packages/client-runtime/src/promptLinks.ts",
    "apps/marketing/",
    "apps/server/src/cloud/",
    "apps/web/src/cloud/",
    "apps/web/src/components/clerk/",
    "apps/web/src/components/cloud/",
    "apps/web/src/components/onboarding/",
    "docs/user/t3-connect-troubleshooting.md",
    "apps/web/src/components/promptLinks/copyPromptLink.ts",
  ],
  // Server CLI: the helper starts over `coder ssh`, never as upstream's `t3` command, and
  // CoderEnvironment replaces upstream's ServerEnvironment.
  // Upstream's runtime startup and state tests build its own server; the helper's startup is
  // coderServer.ts.
  "server CLI": [
    "apps/server/scripts/cli.ts",
    "apps/server/src/serviceLauncher.ts",
    "apps/server/src/binCli.ts",
    "apps/server/src/binMain.ts",
    "apps/server/src/cli/",
    "apps/server/src/cliCompileCache.ts",
    "apps/server/src/environment/ServerEnvironment.ts",
    "apps/server/src/serverRuntimeStartup.test.ts",
    "apps/server/src/serverRuntimeState.test.ts",
    "apps/web/src/components/settings/CliCommandSettingsRow.tsx",
  ],
  // Local editors and provider setup: the helper cannot open an editor on the laptop, and
  // providers are configured in the workspace without in-app sign-in or setup.
  "local editors and provider setup": [
    "apps/server/src/provider/CodexChatGptAuth.ts",
    "apps/server/src/provider/CodexManagedRuntime.test.ts",
    "apps/server/src/provider/ProviderCredentialStore.ts",
    "apps/server/src/provider/resetCreditCoordinator.ts",
    "packages/provider-core/src/server/providerAuthFlow.ts",
    "apps/web/src/components/settings/SourceControlAppSignInSettings.tsx",
    "apps/web/src/components/settings/SourceControlTokenSettings.tsx",
    "docs/user/cursor.md",
    "apps/server/src/process/externalLauncher.ts",
    "apps/server/src/process/externalLauncher.test.ts",
    // Late editor and SSH target discovery (#14519); only the cut launcher and open targets use it.
    "apps/server/src/environment/staleWhileRevalidate.ts",
    "apps/server/src/environment/staleWhileRevalidate.test.ts",
    "apps/web/src/components/settings/CodexSetupSection.tsx",
    "packages/shared/src/editor.ts",
    "apps/server/src/provider/CodexChatGptModels.ts",
    "apps/server/src/provider/CodexInstallation.ts",
    "apps/web/src/components/settings/ProviderSetupSection.tsx",
    "apps/web/src/components/settings/ProviderAuthenticationSection.tsx",
    "apps/web/src/components/settings/MultipleAccountsNote.tsx",
    "apps/web/src/components/settings/ProviderAuthTerminal.tsx",
    "apps/web/src/components/settings/ProviderWizardAuthenticationStep.tsx",
    "apps/server/src/provider/CodexChatGptModels.test.ts",
    "docs/user/providers-claude.md",
    "docs/user/providers-opencode.md",
  ],
  // Tests for cut surfaces: the provider environment panel test drives managed Codex accounts and
  // ACP sign-in, the theme import test the remote catalog and desktop picker, the MCP core test
  // peer links and client scopes, and the app render scenarios upstream's fake environment.
  "tests for cut surfaces": [
    // The desktop theme host (#26324).
    "apps/web/src/state/primaryEnvironment.test.ts",
    "apps/server/src/mcp/McpToolAccess.test.ts",
    "apps/server/src/mcp/McpToolAccess.race.test.ts",
    "apps/server/src/provider/userInputAttachments.test.ts",
    // Upstream tests built on cut surfaces: the fake environment harness, upstream's HTTP peer
    // MCP client, and host credential secret references.
    "apps/web/src/components/ChatView.browser.test.tsx",
    "apps/web/src/components/ChatView.modelPick.browser.test.tsx",
    "apps/server/src/peer/PeerMcpClient.test.ts",
    "apps/server/src/sourceControl/sourceControlHostSecrets.test.ts",
    // Upstream's ACP Registry icon cache (`settings/AcpRegistryIcon.tsx`), which Kilo Code's
    // inlined icon replaces.
    "apps/web/src/components/settings/ProviderSettingsPanel.environment.browser.test.tsx",
    "apps/web/src/components/settings/ThemeImportDialog.browser.test.tsx",
    "apps/server/src/mcp/toolkits/core.test.ts",
    "apps/web/src/components/settings/AddProviderInstanceDialog.environment.browser.test.tsx",
    "apps/web/test/fakeEnvironment.ts",
    "packages/client-runtime/src/state/server.test.ts",
    // Bulk provider updates' management-scope gate (#23183), which the always-grant scopes open.
    "apps/web/src/components/ProviderUpdatesAction.browser.test.tsx",
    // The primary-environment shell factory, which the fork's every-workspace-remote atom replaces.
    "apps/web/src/state/shell.test.ts",
    // The per-instance environment variable section, which Providers does not carry.
    "apps/web/src/components/settings/ProviderInstanceCard.environment.browser.test.tsx",
  ],
  // Relay: no relay, Tailscale, or SSH transport.
  relay: [
    "apps/server/src/environment/DirectEndpoints.ts",
    "apps/server/src/relay/",
    "apps/web/src/state/relay.ts",
    "docs/user/remote-access.md",
    "infra/",
    "packages/client-runtime/src/relay/",
    "packages/contracts/src/relay.ts",
    "packages/ssh/",
    "packages/tailscale/",
    "apps/web/src/components/settings/AddEnvironmentDialog.tsx",
    "apps/web/src/components/settings/ConnectionsSettings.tsx",
    "apps/web/src/components/settings/EnvironmentRoutesList.tsx",
    "apps/web/src/components/settings/LoadBalancingSettings.tsx",
    "apps/web/src/components/settings/PullRequestRoutingSettings.tsx",
    "packages/client-runtime/src/connection/routes.ts",
    "packages/client-runtime/src/state/relayDiscovery.ts",
    "packages/shared/src/relayClient.ts",
    "packages/shared/src/relayJwt.ts",
    "packages/shared/src/Net.ts",
    "apps/server/src/scheduledTasks/RelayDeliveryProof.ts",
  ],
  // Telemetry: no T3-owned telemetry, usage dashboards or plan-window usage limits, diagnostics,
  // or trace export.
  telemetry: [
    "apps/server/src/observability/EventLoopMonitor.ts",
    "apps/server/src/observability/HeapSnapshot.ts",
    "packages/shared/src/httpObservability.ts",
    "apps/server/src/diagnostics/",
    "apps/server/src/provider/Drivers/claudeUsage.ts",
    "apps/server/src/provider/Drivers/claudeUsage.test.ts",
    "apps/web/src/components/settings/DiagnosticsSettings.tsx",
    "apps/web/src/components/settings/DiagnosticsSettings.logic.ts",
    "apps/web/src/components/settings/DiagnosticsSettings.logic.test.ts",
    "apps/web/src/components/settings/ResourceTelemetryDiagnostics.logic.test.ts",
    "apps/web/src/components/settings/ResourceTelemetryDiagnostics.tsx",
    "apps/server/src/observability/HeapAttribution.ts",
    "apps/server/src/observability/Observability.ts",
    "apps/server/src/observability/RpcInstrumentation.ts",
    "apps/server/src/resourceTelemetry/",
    // ProviderUsageAnalytics.ts stays as types and the no-op ProviderTurnAnalytics reference,
    // which carried orchestration files import (#29001).
    /^apps\/server\/src\/telemetry\/(?!ProviderUsageAnalytics\.ts$)/,
    "apps/server/src/usage/",
    "apps/web/src/components/usage/",
    "apps/web/src/components/settings/AddUsageLimitSourceDialog.logic.ts",
    "apps/web/src/components/settings/AddUsageLimitSourceDialog.logic.test.ts",
    "apps/web/src/components/settings/AddUsageLimitSourceDialog.tsx",
    "apps/web/src/components/settings/UsageProviderSettings.tsx",
    "apps/web/src/components/chat/ComposerUsageLimits.tsx",
    "apps/web/src/observability/",
    "apps/web/src/state/usage.ts",
    "packages/client-runtime/src/state/usage.ts",
    "packages/contracts/src/resourceTelemetry.ts",
    "packages/contracts/src/usage.ts",
    "docs/user/usage.md",
    "apps/server/src/provider/Drivers/codexUsage.ts",
    "apps/server/src/provider/EventNdjsonLogger.test.ts",
    "apps/server/src/serverLogger.ts",
    "packages/provider-pi/src/server/usage.ts",
    "packages/shared/src/usageMerge.ts",
    "packages/shared/src/usageMerge.test.ts",
    "docs/user/telemetry.md",
    // observability.ts stays as #43209's routine-span markers, which carried services import.
    "packages/shared/src/observability.test.ts",
  ],
  // Updates and releases: no server self-update, update pill or fleet tracks, npm launcher, CLI
  // archives, or release notes.
  "updates and releases": [
    "apps/web/src/components/sidebar/updateEverythingRun.tsx",
    "apps/web/src/components/sidebar/updateEverythingRun.test.ts",
    "apps/web/src/components/CommandBlock.browser.test.tsx",
    "apps/server/src/serverOwnership.ts",
    "apps/web/src/components/ServerUpdateAction.tsx",
    "apps/web/src/components/sidebar/SidebarUpdatePill.tsx",
    "apps/web/src/components/sidebar/SidebarUpdateCapsule.tsx",
    "apps/web/src/components/sidebar/SidebarUpdateReleaseNotes.tsx",
    "apps/web/src/components/sidebar/UpdateEverythingDialog.tsx",
    "apps/web/src/components/sidebar/updateEverything.logic.ts",
    "apps/web/src/components/sidebar/useUpdateEverything.ts",
    "apps/web/src/state/npmRelease.ts",
    "docs/user/updating.md",
    "packages/shared/src/cliRelease.ts",
    "scripts/build-cli-archive.ts",
    "scripts/build-npm-launcher.ts",
    "scripts/generate-release-notes.ts",
    "scripts/release-smoke.ts",
    "docs/user/background-service.md",
    "scripts/npm-launcher/",
    "scripts/licenses/libatomic.LICENSE",
    "scripts/notify-discord-release.ts",
    "scripts/notify-discord-release.test.ts",
    "scripts/lib/mac-update-assets.ts",
    "scripts/macos-after-pack.ts",
    "scripts/smoke-cli-archive.ts",
    "apps/web/src/components/settings/UpdateTrackSwitchDialog.tsx",
    "packages/client-runtime/src/connection/outdatedHostUpdate.ts",
    "scripts/install.sh",
  ],
  // Peer links: the gateway hub replaces upstream's peer stack, so there is no link request card
  // or client peer-link state.
  "peer links": [
    "packages/client-runtime/src/state/peerPairingCode.ts",
    "apps/web/src/components/chat/LinkRequestCard.tsx",
    "apps/server/src/mcp/linkOrigin.test.ts",
    "apps/server/src/peer/PeerForwarding.test.ts",
    "apps/server/src/peer/RemoteDelegation.test.ts",
    "apps/server/src/peer/PeerLinkRequests.ts",
    "apps/server/src/peer/PeerLinks.test.ts",
    "apps/server/src/peer/handoff/ThreadHandoff.test.ts",
  ],
  // Guest sharing: no guest share links, guest page, or guest HTTP routes.
  "guest sharing": [
    "apps/server/src/guest/",
    "apps/web/src/components/chat/GuestMessageAttachments.tsx",
    "apps/web/src/components/chat/GuestShareControls.tsx",
    "apps/web/src/components/chat/guestMessageStyle.tsx",
    "apps/web/src/components/guest/",
    "apps/web/src/guestPage.ts",
    "apps/web/src/routes/guest.tsx",
  ],
  // Triage and dev replay: no in-app triage of upstream issues and no dev-only replay provider.
  "triage and dev replay": [
    "apps/server/src/triage/",
    "apps/server/scripts/dev-replay/",
    "apps/server/scripts/dev-replay-agent.ts",
    "apps/web/src/components/DevReplayHost.tsx",
    "apps/web/src/components/chat/TriageDraftHero.tsx",
    "apps/web/src/hooks/useStartTriage.ts",
    "apps/web/src/lib/triageTarget.ts",
    "apps/web/src/lib/triageTarget.test.ts",
    "docs/user/triage.md",
  ],
  // Secret providers: no 1Password or other secret provider settings, dialogs, or packages.
  // Contracts keep upstream's settings fields.
  // Managed policy (#27197, #29862, #29911, #29915): organization policy files, the Windows
  // registry and macOS profile readers, the update mirror, and their docs.
  "managed policy": [
    "apps/server/src/policy/",
    "packages/shared/src/managedPolicyFile.ts",
    "docs/user/managed-policy.md",
  ],
  "secret providers": [
    "apps/server/src/secrets/settingsSecretValue.ts",
    "apps/web/src/components/settings/SecretProviderDialog.logic.test.ts",
    "apps/web/src/components/settings/SecretProviderDialog.logic.ts",
    "apps/web/src/components/settings/SecretProviderDialog.tsx",
    "apps/web/src/components/settings/SecretsSettings.tsx",
    "apps/web/src/routes/_chat.settings.secrets.tsx",
    "apps/web/src/components/settings/SecretSourceInput.tsx",
    "apps/web/src/components/settings/SecretSourceInput.browser.test.tsx",
    "apps/server/src/secrets/SecretResolver.ts",
    "apps/server/src/secrets/secretProviderDefinitions.ts",
    "packages/secret-provider-core/",
    "packages/secret-provider-definitions/",
    "packages/secret-provider-onepassword/",
    "docs/user/secrets.md",
  ],
  // Voice input (#30623, #30625, #31769 and follow-ups): work workspaces cannot download speech
  // models, and the audio transport would need a second laptop-to-workspace upload path. speech/
  // keeps only the MP3 frame reader that Codex audio attachments use (#54619).
  "voice input": [
    /^apps\/server\/src\/speech\/(?!synthesisTimings\.ts$)/,
    "apps/server/scripts/speech-catalog.ts",
    "apps/server/scripts/speech-catalog.test.ts",
    "apps/server/scripts/sync-speech-catalog.ts",
    "apps/server/src/textGeneration/TranscriptionPostProcessing.ts",
    "apps/web/src/speech/",
    "apps/web/src/routes/_chat.settings.voice.tsx",
    /^apps\/web\/src\/components\/chat\/(ComposerSpeechButton|VoiceInput(ErrorPill|Pill|Setup))(\.browser\.test)?\.tsx$/,
    /^apps\/web\/src\/components\/settings\/(CloudVoiceConfiguration|MicrophoneTest|SpeechLanguageSelect|SpeechModelComparison|VoiceSettingsPanel|speechModelBrowser)\./,
    "apps/web/src/components/composerContextActions.ts",
    "packages/contracts/src/speech.ts",
    /^packages\/shared\/src\/speech\./,
    "docs/user/voice-input.md",
    "evals/voice-cleanup/",
  ],
  // Other cut web surfaces: the GitHub star prompt (#27832; GitLab is the only host) and guests'
  // screenshot URLs (#26323; workspace images load through the workspace asset route).
  "other web surfaces": [
    "apps/web/src/components/GitHubStarPrompt.tsx",
    // Add to another machine (#22180), which copies ignored files between workspaces.
    "apps/web/src/components/AddProjectToMachineDialog.tsx",
  ],
  // Features cut in the 4f0b74e190 sync: text generators (#33147), use T3 Code in another app
  // (#33196), Cursor Origin (#33093), t3 command install (#33150), the Welcome page (#33209), and
  // macOS fast worktree checkout (#32927).
  "4f0b74e190 cuts": [
    "apps/server/src/textGeneration/TextGenerators.ts",
    "apps/server/src/textGeneration/textGeneratorDrivers.ts",
    "apps/web/src/components/settings/TextGeneratorsSettings.tsx",
    "apps/web/src/textGenerators.ts",
    "docs/user/text-generation.md",
    "apps/web/src/components/mcp/",
    "apps/web/src/components/settings/useAccessEnvironment.ts",
    "packages/source-control-cursor-origin/",
    "apps/web/src/components/InstallT3Commands.tsx",
    "apps/web/src/onboarding/welcomePage.logic.ts",
    "apps/web/src/onboarding/welcomeState.ts",
    "docs/user/welcome-page.md",
    "apps/server/src/vcs/CheckoutCloner.ts",
    // The same-named module is carried for its post-checkout hook runner only.
    /^apps\/server\/src\/vcs\/worktreeCheckoutCache\.test\.ts$/,
  ],
  // Features cut in the c0b67b7631 sync: T3 Connect agent sign-in approval (#33600, #33632,
  // #33645), GitHub watched-PR host events (#33548), usage hubs (#33800), scenarios/e2e (#34007,
  // #34121), native app icons (a11ad7424d), deferred MCP tool exposure (#34245), and upstream
  // files for surfaces the fork had already removed.
  "c0b67b7631 cuts": [
    "apps/web/src/components/auth/ApproveAgentSurface.tsx",
    "apps/web/src/routes/approve-agent.tsx",
    "apps/web/src/state/connectMcpApproval.ts",
    "packages/client-runtime/src/state/connectMcpApproval.ts",
    "apps/server/src/auth/dpop.testkit.ts",
    "packages/source-control-github/src/server/gitHubPullRequestEvents.ts",
    "packages/provider-muse/src/server/driver.test.ts",
    "scripts/e2e.config.ts",
    "scripts/prove-scenario.ts",
    "scripts/scenarios/",
    "apps/server/src/assets/NativeAppIconResolver.ts",
    "apps/server/src/mcp/McpToolExposure.ts",
    "apps/server/src/mcp/toolkits/toolSearch/",
    // Upstream tests of cut surfaces: swipe navigation, the fake app environment, SSH
    // connection routes, and the server environment label.
    "apps/web/src/components/RightPanelTabs.browser.test.tsx",
    "apps/web/src/components/Sidebar.shortcuts.browser.test.tsx",
    // Modify/delete conflicts on surfaces the fork had already removed.
    "apps/server/src/bin.ts",
    "apps/server/src/environment/ServerEnvironmentLabel.ts",
    "apps/server/src/persistence/Migrations/071_PeerLinkFence.ts",
    "apps/server/src/serverRuntimeState.ts",
    "apps/web/src/components/CommandBlock.tsx",
    "apps/web/src/components/HistorySwipeNavigation.tsx",
    "apps/web/src/components/settings/BrowserImportWizard.tsx",
    "apps/web/src/components/settings/LinkedEnvironmentsSettings.tsx",
    "apps/web/src/components/settings/LinkMachineSelect.tsx",
    "apps/web/src/components/settings/updateTrackSwitch.logic.ts",
    "apps/web/src/components/ThreadStatusIndicators.test.ts",
    "apps/web/src/lib/addProjectToMachine.ts",
    "apps/web/src/remoteOpen.ts",
    "apps/web/src/state/queries.filesystem.test.ts",
    "docs/user/outside-agents.md",
    "packages/client-runtime/src/linkRequest.ts",
    "packages/contracts/src/editor.ts",
    "packages/provider-core/src/server/usage.ts",
    "scripts/test-cached.ts",
  ],
  // Features cut in the 2482b03a01 sync: the desktop's folder activation behind sidebar folder
  // drops (#35202), the mobile thread list's steady shells (#34596), voice microphone order
  // (#33140), the desktop updater patch (#26244), a browser test that needs upstream's fake app
  // environment (#25986), and upstream files for surfaces the fork had already removed (remote
  // open targets, HTTP response guards, browser history, client metadata, Cursor fixtures).
  "2482b03a01 cuts": [
    "apps/web/src/hooks/useOpenLocalWorkspace.ts",
    /^packages\/client-runtime\/src\/state\/steadyShells\./,
    "apps/web/src/components/settings/MicrophoneOrderList.tsx",
    "apps/web/src/lib/voiceRecordingStore.ts",
    /^patches\/electron-updater@/,
    "apps/web/src/components/ChatView.handoffCompaction.browser.test.tsx",
    // Modify/delete conflicts on surfaces the fork had already removed.
    "apps/server/scripts/record-cursor-agent-sdk-replay-fixture.ts",
    "apps/server/src/environment/RemoteOpenTargets.ts",
    "apps/server/src/environment/RemoteOpenTargets.test.ts",
    "apps/server/src/httpResponseErrorGuard.ts",
    "apps/server/src/httpResponseErrorGuard.test.ts",
    "apps/server/src/orchestration-v2/Adapters/CursorAdapter.testkit.ts",
    /^apps\/web\/src\/browserHistoryStore\./,
    "apps/web/src/connection/clientMetadata.ts",
    "packages/contracts/src/server.test.ts",
  ],
  // Features cut in the 724f5c6bec sync: Linear and other standalone issue trackers (#19274),
  // copying SnapShots (#37771), file pill
  // drags into Finder and Explorer (#37768, #38096), Kimi (#37555), Command Code's HTTP MCP
  // (#34004), and pieces of already cut surfaces (voice, WSL, OTLP, Windows, release tooling).
  "724f5c6bec cuts": [
    "packages/issue-tracker-linear/",
    "apps/server/src/issue/IssueTrackerConnections.ts",
    "apps/server/src/issue/IssueTrackerHostLive.ts",
    "apps/server/src/persistence/IssueTrackerBindings.ts",
    "apps/server/src/persistence/Migrations/097_IssueTrackerBindings.ts",
    "apps/web/src/components/settings/IssueTrackerSettings.tsx",
    "apps/web/src/state/issueTrackers.ts",
    "packages/client-runtime/src/state/issueTrackers.ts",
    "packages/source-control-core/src/server/IssueTrackerHost.ts",
    "apps/web/src/components/chat/copySnapshot.ts",
    "apps/web/src/useNativeFileDrag.ts",
    "packages/provider-acp-registry/src/server/kimiAcp.ts",
    "packages/provider-acp-registry/src/server/mcpTransport.ts",
    "apps/web/src/components/chat/GlobalVoiceInputIndicator.tsx",
    "packages/shared/src/speechRecommendationPolicy.json",
    "apps/server/src/observability/OtlpExportFailures.ts",
    "apps/server/src/workspace/hostDrivePath.ts",
    "scripts/linux-glibc.ts",
    "scripts/i18n-check.ts",
  ],
  // Features cut in the 83119ae8bd sync: agent feedback (#35871), MCP server sign-in (#39921),
  // the /ws heartbeat (#40932), TanStack Source (#40207), feature flags (#40594), Linear accounts
  // and teams (#39179, #40023), MCP events for outside agents (#40774), reading and pairing linked
  // environments' threads (#39406, #39439, #39515), the environments map and batch linking
  // (#39426, #39445), the preview tunnel and desktop port forwards (#37947, #38045, #39393),
  // proxied usage limits (#30778), mobile:audit (#40102), and upstream release tooling.
  "83119ae8bd cuts": [
    ".cargo/",
    "apps/server/scripts/dev.ts",
    "apps/server/src/eventStreamResponse.ts",
    "apps/server/src/feedback/",
    "apps/server/src/mcp/toolkits/feedback/",
    "apps/server/src/mcpApps/McpSignIn.ts",
    /^apps\/server\/src\/milestones\/MilestoneEvents\./,
    "apps/server/testkit/fixtures/usage_limit/",
    /^apps\/server\/src\/peer\/(PeerClientPairing|PeerThreadRelay|http|linkThreadHttp)\./,
    /^apps\/server\/src\/persistence\/Migrations\/(103_IssueTrackerAdditionalScopes|108_AgentFeedback|109_IssueTrackerAccounts)\./,
    "apps/server/src/issue/IssueTrackerConnections.test.ts",
    /^apps\/server\/src\/socketHeartbeat\./,
    "apps/web/src/components/CommandPalettePortForwardItems.tsx",
    "apps/web/src/components/chat/FeedbackRequestCard.tsx",
    /^apps\/web\/src\/components\/chat\/(LinkedThreadPage|LinkedThreadPane|McpSignInAction|ReadOnlyThreadTimeline)\.tsx$/,
    /^apps\/web\/src\/components\/chat\/ThreadDetailsUsage\.logic\./,
    /^apps\/web\/src\/components\/settings\/(EnvironmentsMap|EnvironmentsMapDetails|LinkSeveralEnvironments)\.tsx$/,
    /^apps\/web\/src\/components\/settings\/environmentsMap\.logic\./,
    "apps/web/src/linkedThreadSurface.ts",
    /^apps\/web\/src\/routes\/_chat\.linked\./,
    "apps/web/src/state/linkedThreadView.ts",
    "apps/web/src/state/portForwards.ts",
    "apps/web/src/state/previewTunnel.ts",
    /^packages\/client-runtime\/src\/(feedbackRequest|linkBatch|linkedThread|webhookAddress)\./,
    /^packages\/client-runtime\/src\/state\/(issueTrackers|peerLinks|previewTunnel)\.test\.ts$/,
    "packages/client-runtime/src/state/previewTunnel.ts",
    "packages/client-runtime/src/state/threadStream.ts",
    "packages/contracts/src/agentFeedback.ts",
    /^packages\/shared\/src\/FeatureFlags\./,
    "packages/shared/src/advertisedEndpoint.test.ts",
    "packages/shared/src/oauthCallback.ts",
    "packages/source-control-tanstack-source/",
    "scripts/aur-release.test.ts",
    "scripts/mobile-audit.ts",
    "scripts/mobile-audit/",
  ],
  // Features cut in the 30a7aae9a3 sync: push-hook approval (#42535), HTTP usage sources
  // (#41291), database migration progress (#37209), Connect device notices (#42311), WSL
  // readiness proofs (#41985), remote editors over SSH (#29771), preview app links (#41168), relay
  // tracing (#42356), MCP event webhooks (#41141), the desktop shell PATH watcher (#31169), the
  // `t3-workflows` skill, upstream's client and server metrics tooling, upstream's numbered
  // internals docs, and upstream files for surfaces the fork had already removed.
  "30a7aae9a3 cuts": [
    "apps/server/src/mcp/McpClientInput.ts",
    /^apps\/server\/src\/mcp\/McpWebhookTransport\./,
    /^apps\/server\/src\/orchestration-v2\/threadSnapshotBody\./,
    "apps/server/src/persistence/DatabaseMigrationProgress.ts",
    "apps/server/src/provider/ProviderHostPathWatcher.ts",
    "apps/web/src/components/chat/PushHooksApprovalDetails.tsx",
    "apps/web/src/components/editorIcons.ts",
    "apps/web/src/editorMenuIcons.tsx",
    "apps/web/src/components/settings/EnvironmentsMap.browser.test.tsx",
    "packages/client-runtime/src/environmentsMap.ts",
    /^apps\/web\/src\/components\/settings\/SimlockDeviceHostEditor\./,
    /^docs\/internals\/(00_glossary|01_architecture|03_providers|04_environment-auth|05_remote|06_t3-connect|07_server-updates|08_product-analytics|09_connection-runtime|11_mobile-layout|12_mobile-navigation|13_mobile-development|15_testing|17_scripts)\.md$/,
    "docs/internals/adding-a-provider.md",
    /^packages\/client-runtime\/src\/connectDeviceNotices\./,
    /^packages\/shared\/src\/(appLinks|databaseMigrationLog|desktopReadinessProof|devProxy|httpReadiness|otelEnvironment|relayTracing)\./,
    "packages/shared/src/usageFormatCopy.ts",
    "packages/shared/src/usageLimitsCopy.ts",
    "skills/",
    /^apps\/server\/src\/background\/KeepAwake\./,
    /^apps\/server\/src\/launcherWatch\./,
    "apps/server/src/legacyServerOwner.ts",
    "apps/server/src/mcp/McpInvocationContext.test.ts",
    /^apps\/server\/src\/provider\/Drivers\/AntigravitySkills\./,
    "apps/server/src/testUtils/shardWeights.json",
    "apps/server/vite.config.ts",
    "apps/web/src/components/ChatMarkdown.permissions.browser.test.tsx",
    "apps/web/src/components/ConnectDeviceApprovalCoordinator.tsx",
    /^apps\/web\/src\/components\/desktopUpdate\.logic\./,
    "apps/web/src/components/media/MediaActions.test.tsx",
    "apps/web/src/components/projectScriptEditor.browser.test.tsx",
    /^apps\/web\/src\/components\/settings\/AcpRegistrySearchStep\./,
    "apps/web/src/components/settings/ThemeSearchSection.tsx",
    "apps/web/src/components/settings/ThemeSearchSection.test.ts",
    "packages/shared/src/openVsxThemes.ts",
    "apps/web/src/hooks/useT3ProjectFileScripts.ts",
    /^apps\/web\/src\/lib\/elementContext\./,
    "apps/web/src/lib/runtime.test.ts",
    "apps/web/src/state/peerLinks.ts",
    "apps/web/test/environmentHttpTest.ts",
    "packages/client-runtime/src/connection/errors.ts",
    "packages/contracts/src/browserImport.ts",
    "packages/contracts/src/managedPolicy.ts",
    "packages/contracts/src/pullRequest.test.ts",
    "scripts/mobile-showcase.ts",
  ],
  // Features cut in the 99582d429f sync: the Jira Cloud issue tracker (#38003), the mobile EPUB
  // WebView page (#44015), the Hermes zip.js and mobile TextDecoder patches (#43214), upstream's
  // metrics and dev-runner lock tooling, docs for cut surfaces (browser, `t3` CLI, diagnostics,
  // Grok), and upstream tests of surfaces the fork had already removed.
  "99582d429f cuts": [
    "packages/issue-tracker-jira/",
    "apps/server/src/issue/IssueTrackerHostLive.test.ts",
    "apps/web/epub-preview.html",
    "apps/web/src/epubPreviewMain.tsx",
    /^patches\/@exodus__bytes@/,
    /^patches\/@zip\.js__zip\.js@/,
    "scripts/metrics/",
    /^scripts\/lib\/dev-runner-lock(\.test)?\.ts$/,
    "docs/user/browser.md",
    "docs/user/cli.md",
    "docs/user/diagnostics.md",
    "docs/user/providers-grok.md",
    "apps/server/src/provider/Drivers/AntigravityRuntimeHealth.test.ts",
  ],
  // Features cut in the 72d700a78c sync: upstream files for surfaces the fork had already removed
  // (run metrics, bounded snapshot transport, OpenCode, managed policy, onboarding, connection
  // presentation, the draft machine picker's browser test, and
  // the source-control account section with its browser test, #41180), the peer-link reachability
  // migration (#45137), upstream's effect patch (only the cut MCP events, #40774), a mobile
  // worklets patch, and a sidebar search browser test that needs the fake app environment (#30278).
  "72d700a78c cuts": [
    // Rotating log writer: its users (event NDJSON logs, event-loop monitor, managed endpoints)
    // are cut.
    "packages/shared/src/logging.ts",
    "packages/shared/src/logging.test.ts",
    "packages/shared/src/logging.rotation.test.ts",
    "apps/server/src/orchestration-v2/boundedSnapshotTransport.test.ts",
    "apps/server/src/orchestration-v2/RunMetrics.test.ts",
    "apps/web/src/state/managedPolicy.ts",
    "packages/client-runtime/src/connection/onboarding.ts",
    "packages/client-runtime/src/connection/presentation.test.ts",
    "apps/web/src/components/chat/useDraftEnvironmentRouting.browser.test.tsx",
    "apps/web/src/components/settings/SourceControlAccountSettings.tsx",
    "apps/web/src/components/settings/SourceControlAccountSettings.logic.ts",
    "apps/web/src/components/settings/SourceControlAccountSettings.logic.test.ts",
    "apps/server/src/persistence/Migrations/120_PeerLinkReachabilityErrors.ts",
    /^patches\/effect@/,
    /^patches\/react-native-worklets@/,
    "apps/web/src/components/Sidebar.search.browser.test.tsx",
  ],
  // Features cut in the 1e6e7d745a sync: the host freeze notice (#45273), Open VSX themes,
  // upstream's t3.json defaults module that the fork's project-config hook replaces, upstream's
  // knip runner and CLI test-file lists (the fork's own Vite config and knip checks stay), and a
  // sidebar folder row browser test that needs the fake app environment (#46765), and the tool
  // failure codes that only agent feedback reads (#46222).
  "1e6e7d745a cuts": [
    "packages/client-runtime/src/connection/hostFreeze.ts",
    "apps/web/src/openVsxThemes.ts",
    "apps/web/src/lib/t3ProjectFileDefaults.ts",
    "scripts/knip-check.ts",
    "scripts/lib/cli-test-files.ts",
    "apps/server/src/mcp/ToolFailures.ts",
  ],
  // Cut in the c2e3cec139 sync: upstream's Blume docs site and its guide images (#44630), the
  // desktop app's `.asar`-safe worktree removal (#48001), and files the fork had already dropped
  // that upstream went on changing: Codex replay recording, the libghostty build script, device
  // sources, the usage page shortcut test, the Codex provider guide, release and signing scripts,
  // dev sharing, and two contracts tests.
  "c2e3cec139 cuts": [
    "apps/docs/",
    "docs/user/images/drag-to-settle.webp",
    "docs/user/images/how-it-works.svg",
    "docs/user/images/provider-instance-card.webp",
    "docs/user/images/right-panel.webp",
    "apps/server/src/AsarSafeFileSystem.ts",
    "apps/server/scripts/codexReplayRecordingRecords.ts",
    "apps/web/scripts/build-libghostty-wasm.sh",
    "apps/web/src/components/settings/DeviceSourcesSettings.tsx",
    "docs/user/providers-codex.md",
    "scripts/lib/dev-share.test.ts",
    "scripts/lib/windows-jsign.test.ts",
    "scripts/resolve-previous-release-tag.ts",
  ],
  // 70ec4c2d73 sync: shared modules only the Nitro mobile port imports (#49141), and files the
  // fork had already dropped that upstream went on changing: host pressure and machine load
  // widgets, the telemetry export test, the desktop update icon, WSL paths, guest sharing, resumed
  // threads, the thread feed, PR review drafts and activity filters, and several tests.
  "70ec4c2d73 cuts": [
    "packages/shared/src/markdownFileIcon.ts",
    "apps/web/src/components/chat/DraftHeroHeadline.browser.test.tsx",
    /^apps\/web\/src\/components\/chat\/ThreadDetailsMachineLoad\./,
    "apps/web/src/components/settings/TelemetryExportSettings.browser.test.tsx",
    "apps/web/src/components/sidebar/DesktopUpdateStatusIcon.tsx",
    /^apps\/web\/src\/components\/sidebar\/(?:SidebarHostPressureWarning|SidebarThreadHostPressure)\./,
    /^apps\/web\/src\/wslPaths\./,
    "packages/client-runtime/src/guideDiffFocus.test.ts",
    "packages/client-runtime/src/issueListFilters.test.ts",
    /^packages\/client-runtime\/src\/(?:pullRequestActivityFilter\.test|pullRequestReviewDrafts)\./,
    /^packages\/client-runtime\/src\/state\/(?:guestShare|resumeThread)\./,
    /^packages\/client-runtime\/src\/work-log\/threadFeed\./,
    "packages/shared/src/formatBytes.ts",
    /^packages\/shared\/src\/(?:messageTimestamp|projectFaviconColorScheme)\./,
    "packages/shared/src/t3McpToolPresentationCopy.ts",
    "scripts/export-android-icons.ts",
    "scripts/i18n-untranslated.ts",
    "scripts/lib/linux-arm64-sea.ts",
    // #48540's CLI asset list, read only by the cut server CLI build and linux-arm64-sea.ts.
    "scripts/lib/cli-assets.ts",
    // Browser tests built on cut surfaces: the fake environment harness and peer-link pairing.
    "apps/web/src/components/settings/LinkEnvironmentDialog.browser.test.tsx",
  ],
  // Files the fork removed in earlier syncs (tests of cut surfaces, mostly) that upstream's
  // #49319 test pruning modified, so they came back as modify/delete conflicts; two test files
  // whose carried cases #49319 deleted; and `subscribeBeforeSnapshot.ts`, which only cut resource
  // telemetry uses once #49319 deleted its test.
  "c4c0b716c2 cuts": [
    "apps/server/scripts/t3-sqlite-state.test.ts",
    "apps/server/src/background/BackgroundPolicy.test.ts",
    "apps/server/src/background/HostPowerMonitor.test.ts",
    "apps/server/src/bootstrap.test.ts",
    "apps/server/src/entrypoint.test.ts",
    "apps/server/src/htmlRender/publicProxy.test.ts",
    "apps/server/src/observability/Metrics.ts",
    "apps/server/src/observability/OtlpEndpointCheck.test.ts",
    "apps/server/src/outboundHttp.test.ts",
    "apps/server/src/persistence/RepositoryErrorCorrelation.test.ts",
    "apps/server/src/provider/CodexChatGptSessionLock.test.ts",
    "apps/server/src/provider/CodexManagedErrors.test.ts",
    "apps/server/src/provider/ProviderAuthService.test.ts",
    "apps/server/src/provider/antigravityCliRelease.test.ts",
    "apps/server/src/provider/claudeResetCredits.test.ts",
    "apps/server/src/provider/providerInstallation.test.ts",
    "apps/server/src/secrets/SecretCheck.test.ts",
    "apps/server/src/utils/subscribeBeforeSnapshot.ts",
    "apps/web/src/authBootstrap.test.ts",
    "apps/web/src/browserFaviconLogic.ts",
    "apps/web/src/browserFaviconStore.ts",
    "apps/web/src/components/ChatView.previewAttach.browser.test.tsx",
    "apps/web/src/components/chat/ThreadServersPanel.browser.test.tsx",
    "apps/web/src/components/chat/composerContextUndo.test.ts",
    "apps/web/src/components/composerContextPresentation.test.ts",
    "apps/web/src/components/settings/AcpRegistryIcon.tsx",
    "apps/web/src/components/settings/CaptureShortcutConfig.browser.test.tsx",
    "apps/web/src/components/settings/SnapShotSettings.logic.ts",
    "apps/web/src/components/settings/SnapShotSetupDialog.logic.test.ts",
    "apps/web/src/components/settings/browserImportWizard.logic.test.ts",
    "apps/web/src/components/settings/deviceHostConnectionChecks.test.ts",
    "apps/web/src/components/settings/deviceHostsSettings.logic.test.ts",
    "apps/web/src/components/settings/simlockDeviceHostsSettings.logic.test.ts",
    "apps/web/src/connection/desktopLocal.test.ts",
    "apps/web/src/connection/platform.test.ts",
    "apps/web/src/connection/storage.test.ts",
    "apps/web/src/desktopAppActivation.test.ts",
    "apps/web/src/editorPreferences.test.ts",
    "apps/web/src/fileContextMenu.test.ts",
    "apps/web/src/hooks/useDefaultTheme.ts",
    "apps/web/src/lib/previewAnnotation.test.ts",
    "apps/web/src/lib/snapShotShortcut.test.ts",
    "apps/web/src/onboarding/firstRun.logic.test.ts",
    "apps/web/src/onboarding/providerReadiness.logic.test.ts",
    "apps/web/src/providerModels.test.ts",
    "apps/web/src/state/desktopUpdate.ts",
    "apps/web/src/versionSkew.test.ts",
    "packages/client-runtime/src/hostPressureDismissals.test.ts",
    "packages/client-runtime/src/state/threadFeedback.test.ts",
    "packages/client-runtime/src/state/usageAccess.test.ts",
    "packages/provider-acp-registry/src/server/opencodeAcp.test.ts",
    "packages/provider-core/src/server/mcpSession.test.ts",
    "packages/shared/src/codexAuthHandoff.test.ts",
    "packages/shared/src/nodeRuntime.test.ts",
    "packages/shared/src/providerAuthReturnUrl.test.ts",
    "packages/shared/src/relayAuth.test.ts",
    "packages/shared/src/remote.test.ts",
    "packages/shared/src/triagePrompt.test.ts",
    "scripts/lib/resolve-catalog.test.ts",
    "scripts/lib/tagged-source-version.test.ts",
    "scripts/merge-release-update-manifests.test.ts",
    "scripts/merge-update-manifests.test.ts",
    "scripts/update-release-package-versions.test.ts",
  ],
  // 43c58fae01 sync: read-aloud (#35910), install and sign-in from Welcome (#49783), headless host
  // approval (#49448), and browser trace uploads; files the fork had already dropped that upstream
  // went on changing (browser traces, Antigravity sign-in, the hosted empty state, add-project
  // targets, the new-thread route, storage documents, background activity, HTTP bounded
  // snapshots, home project scopes, PR serving-project routing, prompt link copy, cached test
  // tooling); and upstream tests of cut surfaces: wire benchmarks, HTTP turn deferral, and
  // response compression.
  "43c58fae01 cuts": [
    "apps/web/src/components/chat/ReadAloudBar.tsx",
    "apps/web/src/components/chat/ReadAloudButton.tsx",
    "apps/web/src/components/settings/CatalogCombobox.tsx",
    "apps/web/src/components/settings/ModelCatalogToolbar.tsx",
    "apps/web/src/components/settings/ReadAloudKeyDialog.tsx",
    "apps/web/src/components/settings/ReadAloudSettingsSection.tsx",
    "apps/web/src/components/settings/SpeechProviderIcon.tsx",
    "packages/client-runtime/src/readAloud.ts",
    "packages/client-runtime/src/readAloudEmoji.ts",
    "packages/contracts/src/readAloud.ts",
    "packages/shared/src/readAloud.ts",
    "apps/server/src/provider/ClaudeAuth.ts",
    "apps/server/src/provider/CodexCliAuth.ts",
    "apps/server/src/provider/VendorCliInstallation.ts",
    "apps/server/src/provider/testFixtures/codexLoginMockPeer.mjs",
    "apps/web/src/components/settings/OpenRouterSignIn.tsx",
    "apps/web/src/components/settings/providerSignInRouting.ts",
    "apps/web/src/onboarding/welcomeSetup.logic.ts",
    "packages/shared/src/vendorCliInstall.ts",
    "packages/contracts/src/relayHostRequests.ts",
    "packages/shared/src/hostRequest.ts",
    "apps/web/src/state/browserTraceUpload.ts",
    "apps/server/src/observability/BrowserTraceCollector.ts",
    "apps/server/src/provider/antigravityCallback.ts",
    "apps/web/src/components/HostedEmptyState.tsx",
    "apps/web/src/components/settings/useSnapShotShortcutRecorder.tsx",
    "apps/web/src/hooks/useAddProjectTargets.ts",
    "apps/web/src/routes/_chat.new.tsx",
    "packages/client-runtime/src/platform/storageDocument.ts",
    "packages/client-runtime/src/rpc/backgroundActivity.ts",
    "packages/client-runtime/src/state/boundedThreadSnapshotHttp.ts",
    "packages/client-runtime/src/state/homeProjectScopes.ts",
    "packages/client-runtime/src/state/pullRequestRouting.ts",
    "packages/shared/src/promptLinksCopy.ts",
    "scripts/lib/cached-tests.ts",
    "scripts/lib/cli-external-packages.ts",
    "apps/server/src/httpCompression.test.ts",
    "apps/server/src/cliVersion.ts",
    "apps/server/src/provider/localBinaryProbe.ts",
  ],
  // 48308f146c sync: the Windows reveal worker (#51623, local reveal is cut) and custom desktop
  // frontends (#51214); files the fork had already dropped that upstream went on changing (the
  // quit-hold overlay, permission update notice, device host settings logic, managed Codex driver,
  // pull request list, and workspace state); and #51386's browser test, which needs upstream's
  // fake environment.
  "48308f146c cuts": [
    "apps/server/src/peer/PeerNameLookup.ts",
    "apps/server/src/peer/peerNameLookupWorker.ts",
    "apps/server/src/outboundHttp.ts",
    "apps/web/vite/desktopFrontend.ts",
    "apps/web/src/desktopFrontend.test.ts",
    "apps/web/src/connection/onboarding.ts",
    "packages/client-runtime/src/state/pullRequestDiffHttp.ts",
    "patches/knip@6.53.0.patch",
    "apps/server/src/process/windowsShellOpen.ts",
    "apps/server/src/process/windowsShellOpen.test.ts",
    "apps/server/src/process/windowsShellOpenWorker.ts",
    "docs/user/custom-frontends.md",
    "apps/web/src/components/QuitHoldOverlay.tsx",
    "apps/web/src/components/PermissionUpdateNotice.ts",
    "apps/web/src/components/settings/deviceHostsSettings.logic.ts",
    "apps/server/src/provider/Drivers/CodexManagedProvider.ts",
    "packages/client-runtime/src/pullRequestList.ts",
    "packages/client-runtime/src/state/workspace.ts",
    "apps/web/src/components/ChatView.bootstrapThreadModel.browser.test.tsx",
  ],
  "447c4291c4 cuts": [
    "apps/server/src/persistence/AuthConnectDevices.ts",
    "apps/server/src/process/windowsJob.ts",
    "apps/web/src/components/chat/VoiceLevelLine.tsx",
    "apps/web/src/components/settings/DeviceHostEditor.tsx",
    "apps/web/src/editorPreferences.ts",
    "apps/web/src/routes/welcome.tsx",
    "docs/user/providers-fx.md",
    "packages/provider-acp-registry/src/server/claudeAcp.ts",
    "scripts/smoke-desktop-app.ts",
    "scripts/whats-new-clip.ts",
    /^patches\/@muse-code__sdk@/,
  ],
  // 9f49fdc79b sync: files the fork had already dropped that upstream's lint sweep (#53347, #53461,
  // #53486) went on changing: managed Codex accounts, desktop and Windows process helpers, replay
  // recording, test sharding, dev and mobile tooling, the page-render proxy, and the dictation
  // text-generation test.
  "9f49fdc79b cuts": [
    "apps/server/scripts/record-muse-msp-replay-fixture.ts",
    "apps/server/scripts/record-pi-rpc-replay-fixture.ts",
    "apps/server/scripts/update-test-shard-weights.ts",
    "apps/server/src/bootstrap.ts",
    "apps/server/src/entrypoint.ts",
    "apps/server/src/htmlRender/publicProxy.ts",
    "apps/server/src/process/windowsVerbatimSpawn.ts",
    "apps/server/src/provider/CodexChatGptHandoff.ts",
    "apps/server/src/provider/CodexChatGptSessionLock.ts",
    "apps/server/src/provider/CodexManagedTokenBroker.ts",
    "apps/server/src/provider/CodexManagedTokenProtocol.ts",
    "apps/server/src/provider/providerInstallation.ts",
    "apps/server/src/testUtils/weightedShardSequencer.ts",
    "apps/server/src/zipArchive.ts",
    "apps/web/scripts/warm-dep-cache.ts",
    "apps/web/src/bundledDev.test.ts",
    "packages/client-runtime/src/hostPressureDismissals.ts",
    "packages/client-runtime/src/state/threadOrderHold.ts",
    "packages/contracts/src/previewCapture.ts",
    "packages/provider-core/src/server/textGenerationOperations.test.ts",
    "packages/shared/src/codexAuthCallback.ts",
    "scripts/lib/cli-executable-imports.ts",
    "scripts/lib/public-config.ts",
    "scripts/lib/sharded-tests.ts",
    "scripts/lib/tagged-source-version.ts",
    "scripts/mobile-behavior.ts",
    "scripts/mobile-e2e.ts",
    "scripts/mobile-showcase-environment.ts",
    "scripts/mock-update-server.ts",
    "scripts/setup-worktree.ts",
    "scripts/tsconfig.json",
  ],
  // 27a7299ec7 sync: the Claude history worker (the CLI transport reads transcripts itself), replay
  // and adapter fixtures of providers not carried, guest share and Codex account dialogs, renaming
  // a remote environment, the remote environment descriptor, shared modules only the mobile app
  // imports, a Windows environment test, and the provider registry mock only the cut MCP toolkit test
  // used. Also this range's files of cut surfaces (Windows FFI, Claude in Chrome, voice waveforms, the
  // startup chunk budget) and the tests of modules earlier syncs cut.
  "27a7299ec7 cuts": [
    "apps/server/src/claudeHistoryWorker.ts",
    "apps/server/src/orchestration-v2/Adapters/MuseAdapter.testkit.ts",
    "apps/server/src/orchestration-v2/Adapters/OpenCodeAdapter.testkit.ts",
    "apps/server/replays/Cursor.replay.test.ts",
    "apps/server/replays/Fx.replay.test.ts",
    "apps/server/replays/Kiro.replay.test.ts",
    "apps/server/replays/Muse.replay.test.ts",
    "apps/server/replays/OpenCode.replay.test.ts",
    "apps/web/src/components/chat/guestShareDialogState.ts",
    "apps/web/src/components/settings/AddCodexAccountDialog.tsx",
    "apps/web/src/components/settings/RenameEnvironmentDialog.tsx",
    "packages/client-runtime/src/environment/descriptor.ts",
    "packages/client-runtime/src/mobileTerminalInput.ts",
    "patches/@react-native-menu__menu@2.0.0.patch",
    "apps/server/src/process/windowsProcessEnvironment.test.ts",
    "packages/client-runtime/src/mobileThreadTitle.ts",
    "packages/client-runtime/src/welcomeMotion.ts",
    "apps/server/src/mcp/AcpMcpStdioBridge.test.ts",
    "apps/server/src/mcp/McpClientOAuth.test.ts",
    "apps/server/src/mcp/McpGateway.test.ts",
    "apps/server/src/mcpApps/McpSignIn.test.ts",
    "apps/server/src/observability/EventLoopMonitor.test.ts",
    "apps/server/src/orchestration-v2/Adapters/AntigravityAdapter.test.ts",
    "apps/server/src/orchestration-v2/Adapters/FxAdapter.test.ts",
    "apps/server/src/orchestration-v2/Adapters/FxAdapter.testkit.ts",
    "apps/server/src/orchestration-v2/NativeChildWorkQuery.test.ts",
    "apps/server/src/orchestration-v2/http.test.ts",
    "apps/server/src/process/windowsProcessNames.ts",
    "apps/server/src/process/windowsProcessTable.ts",
    "apps/server/src/provider/AntigravityProvider.test.ts",
    "apps/server/src/provider/Drivers/AntigravityDriver.test.ts",
    "apps/server/src/provider/Drivers/ClaudeChrome.ts",
    "apps/server/src/provider/Drivers/antigravityUsageReader.test.ts",
    "apps/server/src/provider/antigravityAuthSupport.test.ts",
    "apps/server/src/provider/antigravityUsageLimits.test.ts",
    "apps/server/src/serviceLauncher.test.ts",
    "apps/web/scripts/verify-eager-chunks.ts",
    "apps/web/src/components/files/voiceWaveform.ts",
    "apps/web/src/components/settings/ConnectionsSettings.logic.ts",
    "apps/web/src/connection/desktopLocal.ts",
    "apps/web/src/lib/backgroundActivityReporter.test.ts",
    "packages/client-runtime/src/mobileTerminalInput.test.ts",
    "packages/client-runtime/src/promptLinks.test.ts",
    "packages/shared/src/usageLimits.test.ts",
    "scripts/build-desktop-artifact.test.ts",
    "scripts/lib/cli-external-packages.test.ts",
    "third-party-licenses/onnxruntime-node-1.31.1.txt",
  ],
  // Test fixtures the work download scanner blocks, even base64-encoded, and the test that only
  // reads one of them.
  "download scanner": [
    "apps/web/test/fixtures/file-passwords/",
    "apps/web/test/fixtures/disk-images/",
    /^apps\/web\/src\/components\/files\/diskImage\.test\.ts$/,
  ],
  // Upstream repository tooling: vendored sources, CI, hooks, editor and agent configuration,
  // and operations docs. The fork's .github/ keeps only SECURITY.md.
  "upstream repository tooling": [
    ".pnpmfile.cjs",
    // Upstream's editor settings, including the `.vscode/tsdk/tsgo` launcher (#31028), an
    // extension-less shell script the work download scanner may reject.
    ".vscode/",
    "scripts/package.json",
    "apps/server/scripts/record-codex-app-server-replay-fixture.ts",
    "apps/server/scripts/verify-background-live.ts",
    "apps/server/src/compileCache.ts",
    "packages/effect-codex-app-server/test/examples/codex-app-server-probe.ts",
    /^patches\/(?:@alchemy\.run__(?:test|drizzle)|alchemy)@/,
    "scripts/linux-after-pack.ts",
    "scripts/lib/reference-repos.ts",
    "scripts/sync-reference-repos.ts",
    ".agents/",
    ".claude/",
    ".cursor/",
    ".devcontainer/",
    ".github/",
    ".macroscope/",
    ".repos/",
    ".vite-hooks/",
    // CI-only checks: the transfer budget harness, the agent context budget test, and the built
    // web boot check.
    "apps/server/benchmarks/",
    "apps/server/src/provider/AgentContextBudget.test.ts",
    "apps/server/src/provider/agentContextBudget.json",
    "apps/web/scripts/verify-built-boot.ts",
    "docs/operations/",
    "docs/user/faq.md",
    "scripts/check-changed.ts",
    "scripts/check-changed-command.ts",
    "scripts/dev-runner.ts",
    "scripts/dev-runner.test.ts",
    // Startup profiling (#28566) preloads into upstream's dev runner and CLI, neither carried.
    "scripts/profile-startup.mjs",
    "scripts/profile-startup-modules.mjs",
    // Upstream's ChatMarkdown browser test, which the fork has not carried since its first commit.
    "apps/web/src/components/ChatMarkdown.browser.test.tsx",
    // CodeRabbit's configuration and upstream's MCP tool-use evals.
    ".coderabbit.config.ts",
    "evals/",
    "oxlint-plugin-t3code/",
    "apps/server/scripts/migrate-dev-db.ts",
  ],
  // 0bfb0baf93 sync: files of cut surfaces the fork had already dropped that #54122's i18n change
  // and the test moves (#55708, #55826, #55849) went on changing; #55930's drive path and #55959's
  // voice level tests, whose modules are cut.
  "0bfb0baf93 cuts": [
    "apps/server/scripts/cursorReplayRecordingWorkspace.ts",
    "apps/server/scripts/probe-claude-fork-local-rollback-replay.ts",
    "apps/server/scripts/record-claude-agent-sdk-replay-fixture.ts",
    "apps/server/src/environment/DirectEndpoints.test.ts",
    "apps/server/src/mcp/McpHttpServer.test.ts",
    "apps/server/src/mcp/toolkits/theme/handlers.ts",
    "apps/server/src/mcp/toolkits/theme/tools.ts",
    "apps/server/src/peer/PeerLinkRequests.test.ts",
    "apps/server/src/pullRequest/http.test.ts",
    "apps/server/src/scheduledTasks/webhookRoute.test.ts",
    "apps/server/src/serverLogger.test.ts",
    "apps/server/src/startupAccess.test.ts",
    "apps/server/src/textGeneration/AntigravityTextGeneration.test.ts",
    "apps/server/src/textGeneration/TextGenerators.test.ts",
    "apps/server/src/workspace/hostDrivePath.test.ts",
    "apps/web/src/components/HostFreezeToastCoordinator.ts",
    "apps/web/src/components/chat/ComposerFeedback.tsx",
    "apps/web/src/components/chat/SnapShotAttachmentDetails.tsx",
    "apps/web/src/components/chat/VoiceLevelLine.browser.test.tsx",
    "apps/web/src/components/chat/useUsageLimitsPanel.ts",
    "apps/web/src/components/desktopUpdate.toast.tsx",
    "apps/web/src/components/settings/ConnectDeviceApprovalSettings.tsx",
    "apps/web/src/components/settings/ConnectionDiagnosisDetails.tsx",
    "apps/web/src/components/settings/LocalEnvironmentSetting.tsx",
    "apps/web/src/components/settings/ResourceTelemetryDiagnostics.logic.ts",
    "apps/web/src/components/settings/SecretsSettings.logic.ts",
    "apps/web/src/components/settings/SnapShotSettings.tsx",
    "apps/web/src/components/settings/SnapShotSetupDialog.logic.ts",
    "apps/web/src/components/settings/TelemetryExportSettings.tsx",
    "apps/web/src/components/settings/browserImportWizard.logic.ts",
    "apps/web/src/components/settings/deviceHostConnectionChecks.ts",
    "apps/web/src/components/settings/simlockDeviceHostsSettings.logic.ts",
    "apps/web/src/components/sourceControlAppAccessToast.ts",
    "apps/web/src/editorLabels.ts",
    "apps/web/src/hooks/useDefaultTheme.test.ts",
    "apps/web/src/lib/resourceTelemetryState.ts",
    "apps/web/src/openVsxThemes.browser.test.ts",
    "apps/web/src/providerAuthDelivery.ts",
    "apps/web/src/state/desktopCliCommand.ts",
    "apps/web/src/state/desktopNetworkAccess.ts",
    "apps/web/src/state/desktopSnapShot.ts",
    "apps/web/src/state/desktopSshHosts.ts",
    "apps/web/src/state/desktopWslState.ts",
    "apps/web/src/versionSkew.ts",
    "packages/client-runtime/src/connection/routes.test.ts",
    "packages/client-runtime/src/state/threadFeedback.ts",
    "packages/client-runtime/src/state/usageAccess.ts",
    "packages/client-runtime/src/state/usageProgress.ts",
    "packages/provider-acp-registry/src/server/droidAcp.ts",
    "packages/provider-acp-registry/src/server/ompAcp.ts",
    "packages/provider-acp-registry/src/server/opencodeAcp.ts",
    "packages/shared/src/speechCopy.ts",
  ],
  // ca9acf868e sync: Home Screen widgets (#56206), automatic CLI updates (#55152), terminal pages in
  // the Browser (#44437), the minimap's audio sync (#55355), linked-thread snapshot hashes (#57163),
  // the client-runtime stories and their relay, SSH, and HTTP fakes (#57011), and files of cut
  // surfaces the fork had already dropped.
  "ca9acf868e cuts": [
    "apps/server/src/background/windowsKeepAwake.ts",
    "apps/server/src/homeWidgets.test.ts",
    "apps/server/src/homeWidgets.ts",
    "apps/server/src/mcp/toolkits/homeWidgets/handlers.ts",
    "apps/server/src/mcp/toolkits/homeWidgets/tools.ts",
    "apps/server/src/peer/linkedSnapshotHash.ts",
    "apps/server/src/persistence/Migrations/148_HomeWidgets.ts",
    "apps/server/src/persistence/Migrations/149_HomeWidgetInlineWorkOutput.ts",
    "apps/server/src/provider/AntigravityInstallation.test.ts",
    "apps/server/src/provider/ClaudeAuth.test.ts",
    "apps/server/src/provider/CodexChatGptAuth.test.ts",
    "apps/server/src/provider/ProviderAutoUpdate.ts",
    "apps/server/src/provider/ProviderCredentialStore.test.ts",
    "apps/server/src/terminal/browserCommand.test.ts",
    "apps/server/src/terminal/browserCommand.ts",
    "apps/web/src/browserFaviconStore.test.ts",
    "apps/web/src/components/sidebar/updateEverything.logic.test.ts",
    "docs/user/home-screen-widgets.md",
    "packages/client-runtime/benchmarks/",
    "packages/client-runtime/src/connection/credentialStore.ts",
    "packages/client-runtime/src/pullRequestList.test.ts",
    "packages/client-runtime/src/readAloud.test.ts",
    "packages/client-runtime/stories/",
    "packages/client-runtime/testkit/",
    "packages/contracts/src/homeWidget.ts",
    "packages/shared/src/readAloud.test.ts",
    "packages/shared/src/socketFrameParts.test.ts",
    "patches/expo-camera@58.0.14.patch",
    "scripts/lib/desktop-external-packages.ts",
    "scripts/mobile-native-static-check.ts",
  ],
  // 00a98a03cb sync: GitHub workflow artifacts in pull requests (#56933), the guest share and usage
  // history indexes (migrations 152 and 153), the mobile thread-group editor, the CLI compile cache,
  // the loopback claim, the HTML renderer generator (its output is committed), and files of cut
  // surfaces the fork had already dropped.
  "00a98a03cb cuts": [
    "apps/server/src/background/HostPowerMonitor.ts",
    "apps/server/src/binCli.test.ts",
    "apps/server/src/loopbackClaim.ts",
    "apps/server/src/orchestration-v2/RunMetrics.ts",
    "apps/server/src/persistence/Migrations/152_GuestShareLookupIndex.ts",
    "apps/server/src/persistence/Migrations/153_RunUpdatedEventIndex.ts",
    "apps/server/src/persistence/Migrations/177_ProviderAutoUpdateReleases.ts",
    "apps/web/src/components/pullRequest/PullRequestArtifactsTab.tsx",
    "apps/web/src/components/settings/AuthorizedClientsSettings.browser.test.tsx",
    "apps/web/src/components/settings/CaptureShortcutConfig.tsx",
    "apps/web/src/components/settings/ChatGptWelcomeCoordinator.tsx",
    "apps/web/src/components/settings/ConnectionsSettings.logic.test.ts",
    "apps/web/src/components/ui/qr-code.tsx",
    "apps/web/src/lib/snapShotShortcut.ts",
    "apps/web/src/lib/windowControlsOverlay.ts",
    "apps/web/src/onboarding/providerReadiness.logic.ts",
    "packages/client-runtime/src/connection/diagnosis.test.ts",
    "packages/client-runtime/src/platform/storageDocument.test.ts",
    "packages/client-runtime/src/state/threadProviderInstance.ts",
    "packages/client-runtime/src/state/threadStream.test.ts",
    "packages/client-runtime/src/state/usage.test.ts",
    "packages/client-runtime/src/state/usageSelection.ts",
    "packages/client-runtime/src/threadGroupEditor.ts",
    "packages/shared/src/mobileTheme.ts",
    "packages/shared/src/pullRequestArtifact.ts",
    "scripts/build-npm-launcher.test.ts",
    "scripts/check-changed.test.ts",
    "scripts/generate-html-render.ts",
    "scripts/generate-release-notes.test.ts",
    "scripts/lib/cached-tests.test.ts",
    "scripts/lib/compile-cache.ts",
    "vite.i18n-audit.config.ts",
  ],
  // d39a0b1a31 sync: the web host for desktop catalogs and Open VSX themes split into packages
  // (#58484), the shared-home owner check for SSH hosts (#60407), the PNG scan for device
  // screenshots (#60205), and mobile's native autolink pass.
  "d39a0b1a31 cuts": [
    "apps/server/src/serverOwnerMachine.ts",
    "packages/client-runtime/src/githubStarPrompt.ts",
    "packages/shared/src/markdownNativeAutolinks.ts",
    "scripts/dev-fake-github.ts",
  ],
  // 6620d0316d sync: tiered telemetry and client error reports (#56412), LAN listeners for linked
  // devices (#62720), the MCP gateway's Claude relay (#59040), macOS process environments (#63250),
  // the desktop's Copy file (#63576), the prepared server start (#63185), T3 Connect sign-in
  // recovery (#56953), mobile's provider, MCP server and draft forms (#62888, #62876, #63522) and
  // zip tree, upstream's per-package Vite+ test tasks (#63523), and the users page browser harness.
  "6620d0316d sync": [
    "apps/server/scripts/claudeReplayRecordingConfig.ts",
    /^apps\/server\/src\/environment\/PrivateNetworkListener\./,
    "apps/server/src/environment/ServerEnvironmentMachine.ts",
    "apps/server/src/mcp/StdioMcp.ts",
    "apps/server/src/orchestration-v2/Adapters/ClaudeStdio.ts",
    "apps/server/src/process/macProcessEnvironment.ts",
    "apps/server/src/serverStartup.ts",
    "apps/server/testkit/AnalyticsFixtures.ts",
    "apps/server/testkit/enabledPlugins.ts",
    /^apps\/web\/src\/components\/files\/useFile(?:Copy|Url)\./,
    "apps/web/src/components/settings/TelemetrySettings.tsx",
    "apps/web/src/components/ui/discovery-list.tsx",
    /^apps\/web\/src\/lib\/(?:clientErrorReporting|telemetryFleet)\./,
    "apps/web/test/openApp.tsx",
    /^packages\/client-runtime\/src\/(?:providerInstanceDraft|providerSecretForms|threadJumpHints)\./,
    /^packages\/client-runtime\/src\/state\/(?:savedDrafts|triageTarget)\./,
    "packages/client-runtime/src/zip/zipTree.ts",
    "packages/contracts/src/environmentConnectHttp.ts",
    /^packages\/(?:contracts|provider-core|shared|source-control-gitlab)\/vite\.config\.ts$/,
    "packages/shared/src/telemetryScrub.ts",
    /^patches\/(?:dbus-next|expo-image-manipulator)@/,
  ],
  // d162f3e2f8 sync: the list of shared guest threads (#66787), prose file links read only by
  // mobile (#66256), the auto-balance banner's server update offer (#66385), Antigravity's argument
  // keys (#66538), the ws patch (the gateway turns compression off and the helper has no ws),
  // more per-package Vite+ test tasks, and tests of the desktop About page, desktop update pill,
  // connection routes, and the install script.
  "d162f3e2f8 sync": [
    "apps/server/src/mcp/antigravityToolCall.ts",
    "apps/web/src/components/chat/useAutoBalanceUpdateBanner.tsx",
    "apps/web/src/components/settings/AboutSettingsPanel.browser.test.tsx",
    "apps/web/src/components/settings/SharedThreadsSettings.tsx",
    "apps/web/src/components/sidebar/SidebarUpdatePill.browser.test.tsx",
    "docs/user/guest-links.md",
    /^packages\/client-runtime\/src\/connection\/supervisor\.test\.ts$/,
    /^packages\/(?:effect-codex-app-server|provider-acp-registry|source-control-core)\/vite\.config\.ts$/,
    "packages/shared/src/markdownProseFileLinks.ts",
    /^patches\/ws@/,
    "scripts/install.test.ts",
  ],
};

// The `.repos/` reference-repo syncs (#30472, #30481) conflict in about 19,000 paths at once, so
// output gets a large buffer and paths reach `git rm` on stdin rather than as arguments.
const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 30, shell: false });

const stem = (file) => file.slice(0, file.lastIndexOf("."));
const categoryOf = (path) => {
  for (const [category, entries] of Object.entries(DELETED_PATHS)) {
    for (const entry of entries) {
      const matches =
        entry instanceof RegExp
          ? entry.test(path)
          : entry.endsWith("/")
            ? path.startsWith(entry)
            : path.startsWith(`${stem(entry)}.`);
      if (matches) {
        return category;
      }
    }
  }
  return undefined;
};

// `git ls-files -u` lists one line per stage: `<mode> <sha> <stage>\t<path>`.
const stagesByPath = new Map();
for (const line of git("ls-files", "-u", "-z").split("\0").filter(Boolean)) {
  const [info, path] = line.split("\t");
  const stage = info.split(" ")[2];
  stagesByPath.set(path, (stagesByPath.get(path) ?? "") + stage);
}
if (stagesByPath.size === 0) {
  console.log("No unmerged paths.");
}

const resolved = [];
const left = [];
for (const [path, stages] of [...stagesByPath].sort(([a], [b]) => a.localeCompare(b))) {
  // Stage 1 is the merge base, 2 is ours (coder-only), 3 is theirs (upstream). Without stage 2
  // the fork deleted the file; with 1 and 3 upstream modified it.
  const deletedByUsModifiedByThem = stages === "13";
  const category = categoryOf(path);
  if (deletedByUsModifiedByThem && category) {
    resolved.push({ path, category });
  } else {
    const kind = deletedByUsModifiedByThem
      ? "deleted by fork, modified upstream; not under a deleted path"
      : stages === "12"
        ? "modified by fork, deleted upstream"
        : stages.includes("2") && stages.includes("3")
          ? "content conflict"
          : `stages ${stages}`;
    left.push(`${path}  (${kind})`);
  }
}

if (resolved.length > 0) {
  execFileSync("git", ["rm", "--quiet", "--pathspec-from-file=-", "--pathspec-file-nul"], {
    input: resolved.map(({ path }) => path).join("\0"),
    maxBuffer: 1 << 30,
    shell: false,
  });
  console.log(`Kept deleted (${resolved.length}):`);
  for (const { path, category } of resolved) console.log(`  ${path}  [${category}]`);
}
if (left.length > 0) {
  console.log(`\nLeft for a human (${left.length}):`);
  for (const line of left) console.log(`  ${line}`);
}

const added = git(
  "diff",
  "--cached",
  "--no-renames",
  "--name-only",
  "--diff-filter=A",
  "HEAD",
  "-z",
)
  .split("\0")
  .filter((path) => path && categoryOf(path));
// A carried file (one outside DELETED_PATHS) can import a file upstream adds under a cut prefix
// (#28041's auth/serverInternalPaths.ts, imported by AssetAccess.ts, GitVcsDriverCore.ts, and
// WorkspaceFileSystem.ts). Such a file must be kept, so it is listed apart from the removable ones.
const stripExtension = (path) => path.replace(/\.[cm]?[jt]sx?$/, "");
const readMerged = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};
// Workspace packages by name, so `<pkg>/<sub>` imports resolve through their `exports`.
const workspacePackages = new Map(
  git("ls-files", "-z", "--", "apps/*/package.json", "packages/*/package.json")
    .split("\0")
    .filter(Boolean)
    .flatMap((manifest) => {
      try {
        const parsed = JSON.parse(readFileSync(manifest, "utf8"));
        return [[parsed.name, { dir: NodePath.posix.dirname(manifest), exports: parsed.exports }]];
      } catch {
        return [];
      }
    }),
);
const exportTarget = (value) =>
  typeof value === "string" ? value : (value?.import ?? value?.default ?? value?.types);
/** The repository path an import specifier names, for relative, package, and `~/` imports. */
const resolveSpecifier = (importer, specifier) => {
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    return NodePath.posix.join(NodePath.posix.dirname(importer), specifier);
  }
  // The web app's `~` alias (apps/web/tsconfig.json and vite.config.ts).
  if (specifier.startsWith("~/")) return `apps/web/src/${specifier.slice(2)}`;
  // Scoped (`@t3tools/shared/...`) and unscoped (`effect-acp/compat`) workspace packages.
  const match = /^((?:@[^/]+\/)?[^/@.][^/]*)(?:\/(.+))?$/.exec(specifier);
  const pkg = match ? workspacePackages.get(match[1]) : undefined;
  if (!pkg || typeof pkg.exports !== "object" || pkg.exports === null) return undefined;
  const key = match[2] === undefined ? "." : `./${match[2]}`;
  for (const [pattern, value] of Object.entries(pkg.exports)) {
    const target = exportTarget(value);
    if (typeof target !== "string") continue;
    if (pattern === key) return NodePath.posix.join(pkg.dir, target);
    const star = pattern.indexOf("*");
    if (
      star !== -1 &&
      key.startsWith(pattern.slice(0, star)) &&
      key.endsWith(pattern.slice(star + 1))
    ) {
      const captured = key.slice(star, key.length - (pattern.length - star - 1));
      return NodePath.posix.join(pkg.dir, target.replace("*", captured));
    }
  }
  return undefined;
};
const importersOf = (path) => {
  const stem = NodePath.posix.basename(stripExtension(path));
  let hits = "";
  try {
    hits = git("grep", "-l", "-z", "-F", "-e", stem, "--", "apps", "packages");
  } catch (error) {
    if (error.status !== 1) throw error;
  }
  return hits
    .split("\0")
    .filter((file) => file && file !== path && !categoryOf(file))
    .filter((file) =>
      [...readMerged(file).matchAll(/(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g)].some(
        ([, specifier]) => {
          const resolved = resolveSpecifier(file, specifier);
          return resolved !== undefined && stripExtension(resolved) === stripExtension(path);
        },
      ),
    );
};
const keep = [];
const removable = [];
for (const path of added) {
  // Nothing imports files outside `apps` and `packages`, and ca9acf868e added 5,345 under `.repos`.
  const importers = /^(?:apps|packages)\//.test(path) ? importersOf(path) : [];
  if (importers.length > 0) keep.push({ path, importers });
  else removable.push(path);
}
if (removable.length > 0) {
  console.log(`\nAdded by upstream under deleted paths, not touched (${removable.length}):`);
  for (const path of removable) console.log(`  ${path}  [${categoryOf(path)}]`);
}
if (keep.length > 0) {
  console.log(
    `\nKeep candidates: added under deleted paths but imported by a carried file (${keep.length}):`,
  );
  for (const { path, importers } of keep) {
    console.log(`  ${path}  [${categoryOf(path)}]`);
    for (const importer of importers) console.log(`    imported by ${importer}`);
  }
}
