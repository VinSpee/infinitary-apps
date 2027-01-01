---
title: Un ordinateur sans écran
description: Démarrez Infinitary par une commande sur un serveur Linux ou un autre ordinateur devant lequel personne ne s’assoit, pour que votre second y vive, et pilotez-le depuis votre Mac, votre ordinateur Linux ou votre PC Windows.
---

Votre second peut vivre sur un ordinateur devant lequel personne ne s’assoit, comme un serveur Linux que vous louez ou gardez chez vous.
Là-bas, Infinitary s’exécute sans fenêtre, démarré par une commande.
Vous pilotez votre second depuis un autre ordinateur : un Mac, un ordinateur Linux ou un PC Windows.

Il faut quatre étapes sur l’ordinateur sans écran, puis deux sur votre autre ordinateur :

1. Y installer Infinitary.
2. Le démarrer par une commande.
3. Laisser entrer votre autre ordinateur.
4. Créer un lien.
5. Coller le lien dans Infinitary sur votre autre ordinateur.
6. Connecter un abonnement depuis votre autre ordinateur.

Infinitary peut aussi faire cette installation pour vous.
À son premier lancement sur votre autre ordinateur, choisissez **Un autre ordinateur** et tapez l’adresse que vous utilisez avec SSH pour l’ordinateur sans écran, comme `you@vps`.
Consultez [L’installer sur un autre ordinateur](/fr/first-launch/#set-it-up-on-another-computer).
Cette page fait la même installation à la main, avec des commandes.
Pour le faire avec un iPhone, un iPad ou un téléphone Android et sans autre ordinateur, voir [Configurer avec un téléphone seulement](#set-it-up-with-only-a-phone).

## Ce qu’il vous faut {#what-you-need}

- **Un ordinateur Linux avec un processeur x64 ou ARM64 et systemd**, comme Ubuntu ou Fedora.
  Sous Ubuntu 24.04 ou 26.04 et sous Fedora, le paquet apporte tout le reste dont Infinitary a besoin là-bas.
- **Un compte ordinaire là-bas, pas root.**
  Connectez-vous à ce compte par SSH pour chaque étape ci-dessous.
- **Un réseau commun aux deux ordinateurs.**
  Vos autres ordinateurs ne peuvent pas l’atteindre par Internet : placez donc les deux ordinateurs sur le même réseau privé, comme Tailscale, sauf s’ils partagent un réseau local.
- **Infinitary sur votre autre ordinateur, pas encore configuré.**
  Vous rejoignez votre second depuis son premier lancement.
  Si vous y avez déjà configuré un second, voir [Si votre autre ordinateur a déjà un second](#if-your-other-computer-already-has-a-first-mate).
- **Un abonnement d’IA.**
  Vous vous y connectez depuis votre autre ordinateur, à la fin.
  Vous pouvez installer Claude Code depuis votre autre ordinateur dans Réglages → Intelligence.

## 1. Installer Infinitary {#1-install-infinitary}

Sur la [page des téléchargements](https://getinfinitary.com/fr/downloads/#linux), copiez le lien du paquet pour le système de cet ordinateur.
Puis, sur l’ordinateur sans écran, téléchargez-le et installez-le.
Sous Ubuntu :

```sh
curl -LO <the link you copied>
sudo apt install ./infinitary-*.deb
```

Sous Fedora, installez le .rpm de la même façon, avec `sudo dnf install ./infinitary-*.rpm`.
Le paquet installe aussi git et Xvfb, dont Infinitary a besoin pour s’y exécuter.

Sous NixOS, installez-le depuis la configuration de votre système.
Copiez le lien de la recette Nix sur la page des téléchargements, puis enregistrez la recette à côté de votre configuration :

```sh
sudo curl -L -o /etc/nixos/infinitary.nix <the link you copied>
```

Ajoutez le paquet à cette configuration, puis exécutez `sudo nixos-rebuild switch` :

```nix
environment.systemPackages = [ (pkgs.callPackage ./infinitary.nix { }) ];
```

La recette apporte aussi git et Xvfb.
Si votre configuration est un flake dans un dépôt git, exécutez d’abord `git add` sur la recette, car Nix ne lit que les fichiers que git connaît.

Sur un autre système Linux x64 ou ARM64, téléchargez l’AppImage et autorisez son exécution avec `chmod +x`.
Elle a besoin de git, de Xvfb et de FUSE 2, ainsi que de bibliothèques qu’un ordinateur de bureau possède et qui manquent souvent à un serveur, comme GTK 3.
Partout où cette page indique `infinitary`, tapez plutôt le chemin du fichier AppImage.

## 2. Le démarrer {#2-start-it}

Sous le compte qui doit exécuter votre second, exécutez :

```sh
infinitary start-at-boot
```

Infinitary démarre maintenant, sans fenêtre, puis chaque fois que ce compte ouvre une session.
La commande indique où lire ce qu’il écrit.

Pour qu’il continue de s’exécuter après votre déconnexion, et qu’il démarre chaque fois que l’ordinateur démarre, la commande peut aussi afficher une ligne qu’un administrateur doit exécuter une fois :

```sh
sudo loginctl enable-linger <your account>
```

Tant que cette ligne n’a pas été exécutée, Infinitary s’arrête environ dix secondes après votre déconnexion.

Après la connexion, vous trouverez aussi cette commande dans **Réglages → Appareils** si l’ordinateur a encore besoin d’une autorisation pour démarrer avant votre connexion.
Choisissez **Exécuter via SSH** pour l’exécuter depuis votre fenêtre, avec une clé SSH ou le mot de passe de ce compte.

Pour vérifier qu’Infinitary s’exécute, utilisez `infinitary status`.

Si Infinitary indique qu’il a besoin de Xvfb, installez Xvfb avec les logiciels de votre système, puis exécutez de nouveau la commande.
S’il indique que l’ordinateur n’a pas de systemd pour cet utilisateur, `infinitary help run` liste d’autres façons de le démarrer.

## 3. Laisser entrer votre autre ordinateur {#3-let-your-other-computer-in}

Votre autre ordinateur joint Infinitary sur le port 47623.
Si un pare-feu y est activé, laissez entrer ce port une fois.
Avec ufw, comme sous Ubuntu :

```sh
sudo ufw allow 47623/tcp
```

Avec firewalld, comme sous Fedora :

```sh wrap
sudo firewall-cmd --permanent --add-port=47623/tcp && sudo firewall-cmd --reload
```

## 4. Créer un lien {#4-make-a-link}

```sh
infinitary link
```

La commande affiche un lien, avec les mots « Paste this link into Infinitary on your other computer, at its first launch. »
Le lien fonctionne une fois, pendant dix minutes.
Exécutez de nouveau la commande pour en obtenir un nouveau.

## 5. Rejoindre depuis votre autre ordinateur {#5-join-from-your-other-computer}

1. Ouvrez Infinitary pour la première fois sur votre autre ordinateur.
   Votre second demande où il doit vivre.
2. Choisissez **Un qui tourne déjà**.
3. Choisissez **Coller son lien**, collez le lien et appuyez sur **Continuer**.
4. Infinitary demande une fois s’il faut piloter votre second depuis là.
   Appuyez sur **Le contrôler d’ici**.

Votre autre ordinateur affiche maintenant votre second.
Ses cartes, ses tâches et sa conversation restent sur l’ordinateur sans écran.

Au lieu d’un lien, vous pouvez choisir **Rejoindre par son adresse**, également sous **Un qui tourne déjà**, et taper l’adresse avec laquelle vous vous connectez à cet ordinateur par SSH, comme `you@vps`.
Infinitary demande alors de lui-même un lien à l’Infinitary qui s’y exécute.
Depuis un PC Windows, cet ordinateur doit laisser entrer votre clé SSH, car un PC Windows ne demande aucun mot de passe.

## 6. Connecter un abonnement {#6-connect-a-subscription}

La fenêtre indique ensuite « Connectez-en un pour votre second sur » suivi du nom de cet ordinateur, et « La connexion se fait depuis ici. »
Choisissez votre fournisseur et connectez-vous de la façon qu’il demande, sur l’ordinateur devant lequel vous êtes.
Quand un abonnement peut répondre, la zone de message s’ouvre et votre second est prêt.
Voir [Premier lancement](/fr/first-launch/#connect-a-subscription).

## Configurer avec un téléphone seulement {#set-it-up-with-only-a-phone}

Vous pouvez exécuter les commandes via SSH et piloter votre second depuis l’app Infinitary sur un iPhone, un iPad ou un téléphone Android.
Pour l’instant, une étape demande encore, une fois, la fenêtre d’un autre ordinateur : connecter un abonnement.

1. Installez Infinitary et démarrez-le, comme aux étapes 1 et 2 ci-dessus, avec la ligne de l’administrateur si la commande en affiche une.
2. Ajoutez l’ordinateur à votre réseau Tailscale, pour que votre téléphone le joigne de partout :

   ```sh
   infinitary tailscale on
   ```

   La commande affiche la page de connexion de Tailscale sous forme de lien et de code à scanner.
   Connectez-vous-y avec un compte Tailscale gratuit, et la commande indique quand l’ordinateur est sur le réseau.
   Passez cette étape si l’ordinateur utilise déjà l’app Tailscale, ou si votre téléphone partage toujours son réseau local.
3. Créez un code pour votre téléphone :

   ```sh
   infinitary link --phone
   ```

   Au-dessus du code, la commande vous avertit quand un téléphone sur un autre réseau ne peut pas joindre l’ordinateur.
   En dessous, elle nomme ce qui reste à faire : un pare-feu à ouvrir ou un démarrage automatique à configurer.
4. Installez Infinitary sur votre téléphone, choisissez **Scanner le code** et scannez-le.
   Si le téléphone ne peut pas joindre l’ordinateur, appuyez sur **Activer Tailscale dans cette app** et connectez-vous avec le même compte Tailscale, ou utilisez l’app Tailscale.
5. Connectez un abonnement, une fois, depuis la fenêtre d’un autre ordinateur : suivez-y les étapes 4 à 6 ci-dessus.
   Vous pouvez retirer cet ordinateur ensuite.
6. De retour sur votre téléphone, envoyez à votre second ce que vous voulez faire et l’adresse du dépôt de votre projet.
   Il ajoute le projet et lance votre première tâche.

Une fois un abonnement connecté, votre téléphone envoie des messages, répond aux cartes, approuve les fusions, suit les tâches et connecte Google.
Ceci demande encore la fenêtre d’un ordinateur : ajouter ou renouveler un abonnement, se connecter à GitHub ou à un autre hébergeur de code, connecter les autres intégrations et confirmer le premier appareil autorisé à approuver des secrets.

Sur un Mac ou un PC Windows devant lequel personne ne s’assoit, les mêmes commandes fonctionnent avec le chemin complet de l’app à la place de `infinitary` :

- **Sur un Mac**, tapez `/Applications/Infinitary.app/Contents/MacOS/Infinitary`.
  Il démarre à l’ouverture de session de votre compte : activez donc l’ouverture de session automatique de ce compte dans Réglages Système → Utilisateurs et groupes.
  macOS ne propose l’ouverture de session automatique que si FileVault est désactivé ; si FileVault est activé, c’est le mot de passe saisi au démarrage du Mac qui ouvre la session du compte.
- **Sur un PC Windows**, dans PowerShell, tapez `& "$env:LOCALAPPDATA\Programs\Infinitary\Infinitary.exe"`.
  Il ne s’exécute que pendant que votre session est ouverte : ouvrez-la après chaque redémarrage et verrouillez l’écran au lieu de vous déconnecter.

## Si votre autre ordinateur a déjà un second {#if-your-other-computer-already-has-a-first-mate}

Une fois qu’un abonnement répond sur un ordinateur, celui-ci n’affiche plus son premier lancement.
Pour garder ce second et piloter aussi celui de l’ordinateur sans écran, ouvrez les Réglages → **Appareils** et, sous **Ajouter un autre second**, choisissez **Coller son lien** ou **Rejoindre par son adresse**.
Consultez [Garder plusieurs seconds](/fr/your-other-computers/#keep-several-first-mates).

Pour n’avoir qu’un seul second, déplacez plutôt celui que vous avez vers l’ordinateur sans écran :

1. Ajoutez-lui l’ordinateur sans écran, comme dans [Ajouter un ordinateur](/fr/your-other-computers/#add-a-computer).
2. Sur la ligne de cet ordinateur, activez [Fait tourner votre second](/fr/your-other-computers/#move-your-first-mate).

Ses tâches, ses cartes et sa conversation le suivent.
Vous vous reconnectez là-bas à vos abonnements, et les [Secrets](/fr/secrets/) restent sur l’ordinateur qu’il quitte.

## Le mettre à jour {#update-it}

Installez le nouveau paquet de la même façon qu’à l’étape 1.
Infinitary y remarque la nouvelle version, s’arrête et redémarre dessus de lui-même.

Sous NixOS, enregistrez la nouvelle recette à la place de l’ancienne comme à l’étape 1, puis exécutez `sudo nixos-rebuild switch`.
Exécutez ensuite à nouveau `infinitary start-at-boot` : d’ici là, l’ancienne version continue de tourner sur cet ordinateur.

Pour autoriser les mises à jour sans mot de passe d’un paquet Ubuntu ou Fedora, choisissez **Exécuter via SSH** à côté de la commande sur la ligne de mise à jour de l’ordinateur de votre second.
Vérifiez le compte, l’adresse et la commande, puis saisissez le mot de passe administrateur et choisissez **Exécuter la commande**.
Vous pouvez aussi exécuter cette commande une fois sur cet ordinateur :

```sh
sudo /opt/infinitary/resources/updater/infinitary-allow-updates on
```

`infinitary help run` affiche la même ligne.
Ensuite, **Mettre à jour** pour cet ordinateur installe la nouvelle version sans rien demander là-bas, et un ordinateur que vous avez ajouté se met à jour de lui-même.

## L’arrêter {#stop-it}

```sh
infinitary start-at-boot --off
```

Cela arrête Infinitary là-bas et l’empêche de redémarrer.
Le travail enregistré de votre second reste sur cet ordinateur.

## En cas de problème {#when-something-goes-wrong}

Si Secrets reste verrouillé au démarrage de votre second sous Linux, une carte apparaît dans chaque fenêtre.
Tant que vous ne les déverrouillez pas, l’équipage ne peut pas utiliser les secrets enregistrés, les connexions des Intégrations ni les clés Google et MCP.
Avec GNOME Keyring, saisissez le mot de passe du trousseau sur la carte, même depuis un autre ordinateur.
Avec KWallet ou KeePassXC, déverrouillez le stockage sur l’ordinateur Linux lui-même.
La carte disparaît de toutes les fenêtres dès que Secrets s’ouvre.

- **`infinitary link` indique « Infinitary is not running here, as this user. »**
  Démarrez-le comme à l’étape 2, sous le même compte, puis créez de nouveau le lien.
- **Il indique « Infinitary here controls your first mate on another computer. »**
  Cet ordinateur a déjà rejoint un autre second ; créez plutôt le lien sur cet ordinateur-là.
- **Votre autre ordinateur ne parvient pas à joindre l’adresse du lien.**
  Vérifiez que les deux ordinateurs sont sur le même réseau privé, et que le port 47623 est autorisé, comme à l’étape 3.
- **Infinitary s’est arrêté et vous ne savez pas pourquoi.**
  `infinitary status` indique pourquoi il s’est arrêté la dernière fois, et le journal nommé par `infinitary start-at-boot` dit le reste.
- **Une tâche attend macOS sur un Mac devant lequel personne ne se trouve.**
  macOS pose sa question sur l’écran de ce Mac, et la tâche la nomme.
  Consultez [macOS pose une question sur des fichiers ou des dossiers](/fr/troubleshooting/#macos-asks-about-files-or-folders).

Voir aussi [Vos autres ordinateurs](/fr/your-other-computers/) et [Dépannage](/fr/troubleshooting/).
