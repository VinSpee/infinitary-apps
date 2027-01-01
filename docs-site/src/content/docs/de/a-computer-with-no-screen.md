---
title: Ein Computer ohne Bildschirm
description: Starte Infinitary per Befehl auf einem Linux-Server oder einem anderen Computer, an dem niemand sitzt, damit dein erster Offizier dort lebt, und steuere ihn von deinem Mac, Linux-Computer oder Windows-PC aus.
---

Dein erster Offizier kann auf einem Computer leben, an dem niemand sitzt, etwa einem Linux-Server, den du mietest oder zu Hause betreibst.
Dort läuft Infinitary ohne Fenster und wird per Befehl gestartet.
Du steuerst deinen ersten Offizier von einem anderen Computer aus: einem Mac, einem Linux-Computer oder einem Windows-PC.

Es braucht vier Schritte auf dem Computer ohne Bildschirm, dann zwei auf deinem anderen Computer:

1. Installier Infinitary dort.
2. Starte es mit einem Befehl.
3. Lass deinen anderen Computer herein.
4. Erstell einen Link.
5. Füg den Link in Infinitary auf deinem anderen Computer ein.
6. Verbinde ein Abo von deinem anderen Computer aus.

Infinitary kann diese Einrichtung auch für dich übernehmen.
Wähl beim ersten Start auf deinem anderen Computer **Ein anderer Computer** und tipp die Adresse ein, die du mit SSH für den Computer ohne Bildschirm benutzt, etwa `you@vps`.
Siehe [Auf einem anderen Computer einrichten](/de/first-launch/#set-it-up-on-another-computer).
Diese Seite zeigt dieselbe Einrichtung von Hand, mit Befehlen.
Wie es mit einem iPhone, iPad oder Android-Telefon und ohne anderen Computer geht, steht unter [Nur mit einem Telefon einrichten](#set-it-up-with-only-a-phone).

## Was du brauchst {#what-you-need}

- **Einen Linux-Computer mit x64- oder ARM64-Prozessor und systemd**, etwa mit Ubuntu oder Fedora.
  Unter Ubuntu 24.04 oder 26.04 und unter Fedora bringt das Paket alles andere mit, was Infinitary dort braucht.
- **Ein gewöhnliches Konto dort, nicht root.**
  Melde dich für jeden der folgenden Schritte per SSH bei diesem Konto an.
- **Ein Netzwerk, in dem beide Computer sind.**
  Deine anderen Computer erreichen ihn nicht über das Internet, also bring beide Computer in dasselbe private Netzwerk, etwa Tailscale, außer sie teilen sich ein lokales Netzwerk.
- **Infinitary auf deinem anderen Computer, noch nicht eingerichtet.**
  Du trittst deinem ersten Offizier bei dessen erstem Start bei.
  Wenn du dort schon einen ersten Offizier eingerichtet hast, siehe [Wenn dein anderer Computer schon einen ersten Offizier hat](#if-your-other-computer-already-has-a-first-mate).
- **Ein KI-Abo.**
  Du meldest dich am Ende von deinem anderen Computer aus dabei an.
  Du kannst Claude Code auf deinem anderen Computer unter Einstellungen → Intelligenz installieren lassen.

## 1. Infinitary installieren {#1-install-infinitary}

Kopier auf der [Download-Seite](https://getinfinitary.com/de/downloads/#linux) den Link des Pakets für das System dieses Computers.
Lade es dann auf dem Computer ohne Bildschirm herunter und installier es.
Unter Ubuntu:

```sh
curl -LO <the link you copied>
sudo apt install ./infinitary-*.deb
```

Unter Fedora installierst du die .rpm-Datei genauso, mit `sudo dnf install ./infinitary-*.rpm`.
Das Paket installiert auch git und Xvfb, die Infinitary dort zum Laufen braucht.

Unter NixOS installierst du es über deine Systemkonfiguration.
Kopier auf der Download-Seite den Link des Nix-Rezepts und speichere das Rezept neben deiner Konfiguration:

```sh
sudo curl -L -o /etc/nixos/infinitary.nix <the link you copied>
```

Füg das Paket dieser Konfiguration hinzu und führ dann `sudo nixos-rebuild switch` aus:

```nix
environment.systemPackages = [ (pkgs.callPackage ./infinitary.nix { }) ];
```

Das Rezept bringt auch git und Xvfb mit.
Ist deine Konfiguration ein Flake in einem git-Repository, führ für das Rezept zuerst `git add` aus, denn Nix liest nur Dateien, die git kennt.

Auf einem anderen x64- oder ARM64-Linux-System lädst du das AppImage herunter und erlaubst ihm mit `chmod +x`, zu laufen.
Es braucht installiertes git, Xvfb und FUSE 2 sowie Bibliotheken, die ein Desktop hat und einem Server oft fehlen, etwa GTK 3.
Wo diese Seite `infinitary` sagt, tipp stattdessen den Pfad der AppImage-Datei ein.

## 2. Starten {#2-start-it}

Führ als das Konto, das deinen ersten Offizier ausführen soll, Folgendes aus:

```sh
infinitary start-at-boot
```

Infinitary startet jetzt, ohne Fenster, und wieder, sobald sich dieses Konto anmeldet.
Der Befehl sagt, wo du nachlesen kannst, was es meldet.

Damit es nach dem Abmelden weiterläuft und bei jedem Start des Computers startet, gibt der Befehl womöglich auch eine Zeile aus, die ein Administrator einmal ausführen muss:

```sh
sudo loginctl enable-linger <your account>
```

Bis diese Zeile ausgeführt wurde, stoppt Infinitary etwa zehn Sekunden nach deiner Abmeldung.

Nach dem Verbinden findest du diesen Befehl auch unter **Einstellungen → Geräte**, falls der Computer noch die Erlaubnis braucht, vor der Anmeldung zu starten.
Wähle **Über SSH ausführen**, um ihn in deinem Fenster auszuführen, angemeldet mit einem SSH-Schlüssel oder dem Passwort dieses Kontos.

Ob Infinitary läuft, prüfst du mit `infinitary status`.

Wenn Infinitary sagt, dass es Xvfb braucht, installier Xvfb mit der Software deines Systems und führ den Befehl dann erneut aus.
Wenn es sagt, dass der Computer für diesen Benutzer kein systemd hat, listet `infinitary help run` andere Wege auf, es zu starten.

## 3. Deinen anderen Computer hereinlassen {#3-let-your-other-computer-in}

Dein anderer Computer erreicht Infinitary über Port 47623.
Wenn dort eine Firewall aktiv ist, lass diesen Port einmal herein.
Mit ufw, wie unter Ubuntu:

```sh
sudo ufw allow 47623/tcp
```

Mit firewalld, wie unter Fedora:

```sh wrap
sudo firewall-cmd --permanent --add-port=47623/tcp && sudo firewall-cmd --reload
```

## 4. Einen Link erstellen {#4-make-a-link}

```sh
infinitary link
```

Er gibt einen Link aus, mit den Worten „Paste this link into Infinitary on your other computer, at its first launch.“
Der Link funktioniert einmal, zehn Minuten lang.
Führ den Befehl für einen neuen erneut aus.

## 5. Von deinem anderen Computer aus beitreten {#5-join-from-your-other-computer}

1. Öffne Infinitary zum ersten Mal auf deinem anderen Computer.
   Dein erster Offizier fragt, wo er wohnen soll.
2. Wähl **Einer, der schon läuft**.
3. Wähl **Link einfügen**, füg den Link ein und drück **Weiter**.
4. Infinitary fragt einmal, ob du deinen ersten Offizier von dort aus steuern willst.
   Drück **Von hier aus steuern**.

Dein anderer Computer zeigt jetzt deinen ersten Offizier.
Seine Karten, Aufgaben und Unterhaltung bleiben auf dem Computer ohne Bildschirm.

Statt eines Links kannst du, ebenfalls unter **Einer, der schon läuft**, **Über die Adresse beitreten** wählen und die Adresse eintippen, mit der du dich per SSH bei diesem Computer anmeldest, etwa `you@vps`.
Infinitary bittet dann das dort laufende Infinitary von selbst um einen Link.
Von einem Windows-PC aus muss dieser Computer deinen SSH-Schlüssel hereinlassen, da ein Windows-PC nach keinem Passwort fragt.

## 6. Ein Abo verbinden {#6-connect-a-subscription}

Das Fenster sagt dann „Verbinde eins für deinen ersten Offizier auf“ und den Namen dieses Computers, und „Die Anmeldung läuft von hier aus.“
Wähl deinen Anbieter und melde dich so an, wie er es verlangt, auf dem Computer, an dem du sitzt.
Sobald ein Abo antworten kann, öffnet sich das Nachrichtenfeld und dein erster Offizier ist bereit.
Siehe [Der erste Start](/de/first-launch/#connect-a-subscription).

## Nur mit einem Telefon einrichten {#set-it-up-with-only-a-phone}

Du kannst die Befehle über SSH ausführen und deinen ersten Offizier von der Infinitary-App auf einem iPhone, iPad oder Android-Telefon aus steuern.
Vorerst braucht ein Schritt noch einmal das Fenster eines anderen Computers: das Verbinden eines Abos.

1. Installier und starte Infinitary wie in den Schritten 1 und 2 oben, samt der Zeile für den Administrator, falls der Befehl eine ausgibt.
2. Füg den Computer zu deinem Tailscale-Netzwerk hinzu, damit dein Telefon ihn von überall erreicht:

   ```sh
   infinitary tailscale on
   ```

   Der Befehl gibt die Anmeldeseite von Tailscale als Link und als Code zum Scannen aus.
   Melde dich dort mit einem kostenlosen Tailscale-Konto an, und der Befehl sagt, wann der Computer im Netzwerk ist.
   Überspring diesen Schritt, wenn der Computer schon die Tailscale-App nutzt oder dein Telefon immer in seinem lokalen Netzwerk ist.
3. Erstell einen Code für dein Telefon:

   ```sh
   infinitary link --phone
   ```

   Über dem Code warnt er dich, wenn ein Telefon in einem anderen Netzwerk den Computer nicht erreicht.
   Darunter nennt er, was noch fehlt: eine Firewall, die du öffnest, oder ein Start beim Hochfahren, den du einrichtest.
4. Hol dir Infinitary auf dein Telefon, wähl **Code scannen** und scann ihn.
   Wenn das Telefon den Computer nicht erreicht, drück **Tailscale in dieser App einschalten** und melde dich mit demselben Tailscale-Konto an, oder nutz die Tailscale-App.
5. Verbinde einmal ein Abo im Fenster eines anderen Computers: Folg dort den Schritten 4 bis 6 oben.
   Danach kannst du diesen Computer wieder entfernen.
6. Zurück auf deinem Telefon schreibst du deinem ersten Offizier, was er tun soll, und die Adresse des Repositorys deines Projekts.
   Er fügt das Projekt hinzu und startet deine erste Aufgabe.

Sobald ein Abo verbunden ist, sendet dein Telefon Nachrichten, beantwortet Karten, genehmigt Merges, verfolgt Aufgaben und verbindet Google.
Das braucht noch das Fenster eines Computers: ein Abo hinzufügen oder erneuern, dich bei GitHub oder einem anderen Code-Host anmelden, die übrigen Integrationen verbinden und das erste Gerät bestätigen, das Geheimnisse freigeben darf.

Auf einem Mac oder Windows-PC, an dem niemand sitzt, funktionieren dieselben Befehle mit dem vollen Pfad der App statt `infinitary`:

- **Auf einem Mac** tippst du `/Applications/Infinitary.app/Contents/MacOS/Infinitary`.
  Infinitary startet, wenn sich dein Konto anmeldet, also schalte für dieses Konto in den Systemeinstellungen → Benutzer & Gruppen die automatische Anmeldung ein.
  macOS bietet die automatische Anmeldung nur an, wenn FileVault ausgeschaltet ist; ist FileVault eingeschaltet, meldet das Passwort, das du beim Start des Mac eingibst, das Konto an.
- **Auf einem Windows-PC** tippst du in PowerShell `& "$env:LOCALAPPDATA\Programs\Infinitary\Infinitary.exe"`.
  Infinitary läuft nur, solange dein Konto angemeldet ist, also melde dich nach jedem Neustart an und sperr den Bildschirm, statt dich abzumelden.

## Wenn dein anderer Computer schon einen ersten Offizier hat {#if-your-other-computer-already-has-a-first-mate}

Sobald auf einem Computer ein Abo antwortet, zeigt er seinen ersten Start nicht mehr.
Um diesen ersten Offizier zu behalten und zusätzlich den auf dem Computer ohne Bildschirm zu steuern, öffne die Einstellungen → **Geräte** und wähl unter **Weiteren ersten Offizier hinzufügen** **Link einfügen** oder **Über die Adresse beitreten**.
Siehe [Mehrere erste Offiziere behalten](/de/your-other-computers/#keep-several-first-mates).

Wenn du nur einen ersten Offizier haben willst, zieh stattdessen den vorhandenen auf den Computer ohne Bildschirm um:

1. Füg ihm den Computer ohne Bildschirm hinzu, wie unter [Einen Computer hinzufügen](/de/your-other-computers/#add-a-computer).
2. Schalte in der Zeile dieses Computers [Führt deinen ersten Offizier aus](/de/your-other-computers/#move-your-first-mate) ein.

Seine Aufgaben, Karten und Unterhaltung ziehen mit.
Du meldest dich dort erneut bei deinen Abos an, und [Geheimnisse](/de/secrets/) bleiben auf dem Computer, den er verlässt.

## Aktualisieren {#update-it}

Installier das neue Paket genauso wie in Schritt 1.
Infinitary dort bemerkt die neue Version, stoppt und startet von selbst mit ihr neu.

Unter NixOS speicherst du das neue Rezept wie in Schritt 1 über das alte und führst `sudo nixos-rebuild switch` aus.
Führ dann `infinitary start-at-boot` noch einmal aus: Bis dahin läuft dort die alte Version weiter.

Um Updates eines Ubuntu- oder Fedora-Pakets ohne Passwort zu erlauben, wähle **Über SSH ausführen** neben dem Befehl in der Updatezeile für den Computer deines ersten Offiziers.
Prüfe Konto, Adresse und Befehl, gib das Administratorpasswort ein und wähle **Befehl ausführen**.
Du kannst auch einmal diesen Befehl auf dem betreffenden Computer ausführen:

```sh
sudo /opt/infinitary/resources/updater/infinitary-allow-updates on
```

`infinitary help run` zeigt dieselbe Zeile.
Danach installiert **Aktualisieren** für diesen Computer die neue Version, ohne dass dort etwas gefragt wird, und ein Computer, den du hinzugefügt hast, aktualisiert sich von selbst.

## Stoppen {#stop-it}

```sh
infinitary start-at-boot --off
```

Das stoppt Infinitary dort und verhindert, dass es wieder startet.
Die gespeicherte Arbeit deines ersten Offiziers bleibt auf diesem Computer.

## Wenn etwas schiefgeht {#when-something-goes-wrong}

Sind die Geheimnisse beim Start deines ersten Offiziers unter Linux noch gesperrt, erscheint in jedem Fenster eine Karte.
Bis du sie entsperrst, kann die Crew gespeicherte Geheimnisse, Anmeldungen aus Integrationen sowie Google- und MCP-Schlüssel nicht nutzen.
Bei GNOME Keyring gibst du das Schlüsselbund-Passwort auf der Karte ein, auch von einem anderen Computer aus.
Bei KWallet oder KeePassXC entsperrst du den Speicher auf dem Linux-Computer selbst.
Sobald sich die Geheimnisse öffnen, verschwindet die Karte aus allen Fenstern.

- **`infinitary link` sagt „Infinitary is not running here, as this user.“**
  Starte es wie in Schritt 2, als dasselbe Konto, und erstell den Link dann erneut.
- **Es sagt „Infinitary here controls your first mate on another computer.“**
  Dieser Computer ist schon einem anderen ersten Offizier beigetreten; erstell den Link stattdessen auf jenem Computer.
- **Dein anderer Computer erreicht die Adresse im Link nicht.**
  Prüf, ob beide Computer im selben privaten Netzwerk sind und ob Port 47623 hereingelassen wird, wie in Schritt 3.
- **Infinitary hat gestoppt und du weißt nicht, warum.**
  `infinitary status` sagt, warum es zuletzt gestoppt hat, und das Log, das `infinitary start-at-boot` genannt hat, sagt den Rest.
- **Eine Aufgabe wartet auf macOS, auf einem Mac, an dem niemand sitzt.**
  macOS fragt auf dem Bildschirm dieses Mac, und die Aufgabe nennt die Frage.
  Siehe [macOS fragt nach Dateien oder Ordnern](/de/troubleshooting/#macos-asks-about-files-or-folders).

Siehe auch [Deine anderen Computer](/de/your-other-computers/) und [Fehlerbehebung](/de/troubleshooting/).
