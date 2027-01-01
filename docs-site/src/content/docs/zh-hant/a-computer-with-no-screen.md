---
title: 沒有螢幕的電腦
description: 在 Linux 伺服器或其他沒人坐在前面的電腦上用指令啟動 Infinitary，讓大副住在那裡，再從你的 Mac、Linux 電腦或 Windows PC 控制它。
---

你的大副可以住在一台沒人坐在前面的電腦上，例如你租用或放在家裡的 Linux 伺服器。
在那裡，Infinitary 沒有視窗，是用指令啟動的。
你從另一台電腦控制大副：一台 Mac、一台 Linux 電腦或一台 Windows PC。

在沒有螢幕的電腦上要做四個步驟，接著在你的另一台電腦上做兩個：

1. 在那裡安裝 Infinitary。
2. 用指令啟動它。
3. 讓你的另一台電腦進來。
4. 產生一個連結。
5. 把連結貼到另一台電腦上的 Infinitary。
6. 從另一台電腦連結訂閱方案。

Infinitary 也可以替你完成這些設定。
在另一台電腦上第一次啟動時，選擇 **另一台電腦**，輸入你以 SSH 連到沒有螢幕的電腦時用的位址，例如 `you@vps`。
請參閱[在另一台電腦上設定](/zh-hant/first-launch/#set-it-up-on-another-computer)。
本頁用指令手動完成同樣的設定。
如果只有 iPhone、iPad 或 Android 手機，沒有另一台電腦，請參閱[只用手機設定](#set-it-up-with-only-a-phone)。

## 你需要什麼 {#what-you-need}

- **一台有 x64 或 ARM64 處理器和 systemd 的 Linux 電腦**，例如 Ubuntu 或 Fedora。
  在 Ubuntu 24.04 或 26.04 以及 Fedora 上，套件會帶來 Infinitary 在那裡需要的其他所有東西。
- **那裡的一個一般帳號，不是 root。**
  下面的每個步驟都要透過 SSH 登入那個帳號來做。
- **一個兩台電腦都在的網路。**
  你的其他電腦無法透過網際網路連上它，所以除非兩台電腦在同一個區域網路上，否則請讓它們連上同一個私人網路，例如 Tailscale。
- **另一台電腦上還沒設定的 Infinitary。**
  你會在它第一次啟動時加入大副。
  如果你已經在那裡設定了大副，請參閱[如果你的另一台電腦已經有大副](#if-your-other-computer-already-has-a-first-mate)。
- **一個 AI 訂閱方案。**
  最後你會從另一台電腦登入它。
  你可以在另一台電腦的「設定」→「智慧等級」中安裝 Claude Code。

## 1. 安裝 Infinitary {#1-install-infinitary}

在[下載頁面](https://getinfinitary.com/zh-hant/downloads/#linux)上，複製適合那台電腦系統的套件連結。
然後在沒有螢幕的電腦上下載並安裝。
在 Ubuntu 上：

```sh
curl -LO <the link you copied>
sudo apt install ./infinitary-*.deb
```

在 Fedora 上，用同樣的方式安裝 .rpm：`sudo dnf install ./infinitary-*.rpm`。
套件也會安裝 git 和 Xvfb，Infinitary 在那裡執行需要它們。

在 NixOS 上，透過系統設定安裝。
在該頁面上複製 Nix 配方的連結，然後把配方儲存到你的設定旁邊：

```sh
sudo curl -L -o /etc/nixos/infinitary.nix <the link you copied>
```

把套件加入該設定，然後執行 `sudo nixos-rebuild switch`：

```nix
environment.systemPackages = [ (pkgs.callPackage ./infinitary.nix { }) ];
```

配方也會帶來 git 和 Xvfb。
如果你的設定是 git 儲存庫中的 flake，請先對配方執行 `git add`，因為 Nix 只讀取 git 已知的檔案。

在其他 x64 或 ARM64 Linux 系統上，下載 AppImage，並用 `chmod +x` 讓它可以執行。
它需要安裝 git、Xvfb 和 FUSE 2，還需要桌上型電腦有、伺服器卻常常缺少的程式庫，例如 GTK 3。
這一頁寫著 `infinitary` 的地方，都改為輸入 AppImage 檔案的路徑。

## 2. 啟動它 {#2-start-it}

以應該執行大副的帳號，執行：

```sh
infinitary start-at-boot
```

Infinitary 會立刻啟動，沒有視窗，而且每次那個帳號登入時都會再啟動。
指令會告訴你去哪裡讀它輸出的內容。

為了在你登出後繼續執行，並在電腦每次開機時啟動，指令也可能印出一行，讓管理員執行一次：

```sh
sudo loginctl enable-linger <your account>
```

在執行那一行之前，你登出約十秒後，Infinitary 就會停止。

連接後，如果電腦仍需取得在登入前啟動的權限，你也能在 **設定 → 裝置** 中找到這個指令。
選擇 **透過 SSH 執行**，即可在視窗中使用 SSH 金鑰或該帳號的密碼登入並執行指令。

想確認 Infinitary 正在執行，請使用 `infinitary status`。

如果 Infinitary 說它需要 Xvfb，請用系統的軟體安裝 Xvfb，然後再執行一次指令。
如果它說這台電腦沒有給這個使用者的 systemd，`infinitary help run` 會列出其他啟動方式。

## 3. 讓你的另一台電腦進來 {#3-let-your-other-computer-in}

你的另一台電腦透過連接埠 47623 連到 Infinitary。
如果那裡開著防火牆，請允許這個連接埠一次。
使用 ufw 時，例如在 Ubuntu 上：

```sh
sudo ufw allow 47623/tcp
```

使用 firewalld 時，例如在 Fedora 上：

```sh wrap
sudo firewall-cmd --permanent --add-port=47623/tcp && sudo firewall-cmd --reload
```

## 4. 產生連結 {#4-make-a-link}

```sh
infinitary link
```

它會印出一個連結，並附上一句「Paste this link into Infinitary on your other computer, at its first launch.」
連結只能用一次，效期十分鐘。
想要新的連結，就再執行一次這個指令。

## 5. 從另一台電腦加入 {#5-join-from-your-other-computer}

1. 在另一台電腦上第一次打開 Infinitary。
   你的大副會問它應該住在哪裡。
2. 選擇 **一台已在執行的電腦**。
3. 選擇 **貼上它的連結**，貼上連結，然後按 **繼續**。
4. Infinitary 會問一次是否要從那裡控制大副。
   按 **從這裡控制它**。

現在你的另一台電腦會顯示你的大副。
它的卡片、任務和對話都留在沒有螢幕的電腦上。

你也可以不用連結，改選 **用位址加入**（同樣在 **一台已在執行的電腦** 底下），輸入你以 SSH 登入那台電腦時用的位址，例如 `you@vps`。
接著 Infinitary 會自己向在那裡執行的 Infinitary 要一個連結。
從 Windows PC 加入時，那台電腦必須接受你的 SSH 金鑰，因為 Windows PC 不會詢問密碼。

## 6. 連結訂閱方案 {#6-connect-a-subscription}

接著視窗會顯示「在……上為你的大副連結一個方案。登入會從這裡進行。」，「……」是那台電腦的名稱。
在你面前的這台電腦上選擇你的供應商，並依照它的要求登入。
訂閱方案可以回應後，訊息框會開啟，你的大副也就準備好了。
請參閱[第一次啟動](/zh-hant/first-launch/#connect-a-subscription)。

## 只用手機設定 {#set-it-up-with-only-a-phone}

你可以透過 SSH 執行這些指令，並用 iPhone、iPad 或 Android 手機上的 Infinitary App 控制你的大副。
目前仍有一個步驟需要用一次另一台電腦的視窗：連結訂閱方案。

1. 照上面的第 1 步和第 2 步安裝並啟動 Infinitary；如果指令印出要讓管理員執行的那一行，也請執行它。
2. 將這台電腦加入你的 Tailscale 網路，手機就能從任何地方連線到它：

   ```sh
   infinitary tailscale on
   ```

   它會以連結和可掃描的 QR Code 印出 Tailscale 的登入頁面。
   用免費的 Tailscale 帳號在那裡登入，電腦加入網路後指令會告訴你。
   如果這台電腦已經在使用 Tailscale App，或你的手機一直與它在同一個區域網路上，請跳過這一步。
3. 為你的手機產生 QR Code：

   ```sh
   infinitary link --phone
   ```

   如果其他網路中的手機無法連線到這台電腦，它會在 QR Code 上方提醒你。
   QR Code 下方會列出還需要做的事：開放防火牆，或設定開機啟動。
4. 在手機上安裝 Infinitary，選擇 **掃描條碼** 並掃描它。
   如果手機無法連線到這台電腦，請按 **開啟 App 內建 Tailscale** 並用同一個 Tailscale 帳號登入，或使用 Tailscale App。
5. 在另一台電腦的視窗中連結一次訂閱方案：在那裡照上面的第 4 步到第 6 步操作。
   之後你可以移除那台電腦。
6. 回到手機上，傳訊息給你的大副，說明你想做什麼，並附上專案儲存庫的位址。
   它會加入專案並開始你的第一個任務。

連結訂閱方案後，你可以用手機傳送訊息、回答卡片、核准合併、查看任務，並連結 Google。
這些仍然需要電腦的視窗：新增或更新訂閱方案的登入、登入 GitHub 或其他程式碼託管服務、連結其他整合，以及確認第一台可以核准機密的裝置。

在沒人坐在前面的 Mac 或 Windows PC 上，同樣的指令也能使用，只要用 App 的完整路徑代替 `infinitary`：

- **在 Mac 上**，輸入 `/Applications/Infinitary.app/Contents/MacOS/Infinitary`。
  它會在你的帳號登入時啟動，因此請在系統設定 → 使用者與群組中為該帳號開啟自動登入。
  只有在 FileVault 關閉時，macOS 才提供自動登入；如果 FileVault 已開啟，Mac 啟動時輸入的密碼會登入該帳號。
- **在 Windows PC 上**，在 PowerShell 中輸入 `& "$env:LOCALAPPDATA\Programs\Infinitary\Infinitary.exe"`。
  它只在你的帳號登入期間執行，因此每次重新啟動後都要登入，離開時鎖定螢幕而不是登出。

## 如果你的另一台電腦已經有大副 {#if-your-other-computer-already-has-a-first-mate}

一台電腦上只要有訂閱方案回應過，它就不會再顯示第一次啟動的畫面。
要保留那位大副，同時也控制沒有螢幕的電腦上的那位，請打開設定 → **裝置**，在 **新增另一位大副** 下選擇 **貼上它的連結** 或 **用位址加入**。
請參閱[保留多位大副](/zh-hant/your-other-computers/#keep-several-first-mates)。

如果只想要一位大副，請把你現有的那位搬到沒有螢幕的電腦上：

1. 依照[加入電腦](/zh-hant/your-other-computers/#add-a-computer)的方式，把沒有螢幕的電腦加入給它。
2. 在那台電腦那一列，打開[執行你的大副](/zh-hant/your-other-computers/#move-your-first-mate)。

它的任務、卡片和對話都會跟著過去。
你要在那裡重新登入你的訂閱方案，而[機密](/zh-hant/secrets/)會留在它離開的那台電腦上。

## 更新 {#update-it}

用和第 1 步相同的方式安裝新的套件。
那裡的 Infinitary 會注意到新版本，自己停止，再用新版本重新啟動。

在 NixOS 上，按照第 1 步的方式用新配方覆蓋舊配方，並執行 `sudo nixos-rebuild switch`。
然後再執行一次 `infinitary start-at-boot`：在那之前，那裡會一直執行舊版本。

若要允許 Ubuntu 或 Fedora 套件免密碼更新，請在大副所在電腦的更新列中選擇指令旁的 **透過 SSH 執行**。
檢查帳號、位址和指令，然後輸入管理員密碼並選擇 **執行指令**。
你也可以在那部電腦上執行一次以下指令：

```sh
sudo /opt/infinitary/resources/updater/infinitary-allow-updates on
```

`infinitary help run` 也會顯示同一行。
之後，那台電腦的 **更新** 會安裝新版本，在那裡不會要求任何東西，你加入的電腦也會自動更新。

## 停止 {#stop-it}

```sh
infinitary start-at-boot --off
```

這會停止那裡的 Infinitary，並讓它不再啟動。
大副保存的工作會留在那台電腦上。

## 出問題時 {#when-something-goes-wrong}

如果大副在 Linux 上啟動後機密仍然鎖著，每個視窗都會顯示一張卡片。
解鎖前，船員無法使用已儲存的機密、在「整合」中登入的帳號，以及 Google 和 MCP 金鑰。
如果使用 GNOME Keyring，你可以在卡片上輸入金鑰圈密碼，即使在另一台電腦上也可以。
如果使用 KWallet 或 KeePassXC，請在那台 Linux 電腦上解鎖儲存區。
機密一開啟，所有視窗中的卡片就會消失。

- **`infinitary link` 顯示「Infinitary is not running here, as this user.」**
  以同一個帳號照第 2 步啟動它，然後再產生一次連結。
- **它顯示「Infinitary here controls your first mate on another computer.」**
  那台電腦已經加入了另一位大副；請改在那台電腦上產生連結。
- **你的另一台電腦連不到連結裡的位址。**
  確認兩台電腦連上同一個私人網路，而且連接埠 47623 已照第 3 步允許。
- **Infinitary 停止了，你不知道原因。**
  `infinitary status` 會說明它上次停止的原因，`infinitary start-at-boot` 指出的日誌會說明其餘的部分。
- **任務在一台沒有人在旁邊的 Mac 上等待 macOS。**
  macOS 會在那台 Mac 自己的螢幕上詢問，任務會寫明這個問題。
  請參閱[macOS 詢問檔案或檔案夾](/zh-hant/troubleshooting/#macos-asks-about-files-or-folders)。

另請參閱[你的其他電腦](/zh-hant/your-other-computers/)和[疑難排解](/zh-hant/troubleshooting/)。
