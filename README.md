# NzKey Flash

**[Open the official website](https://sornisith.github.io/nzkey-flash/)**

![Official website](images/tag-official.svg)

NzKey Flash is a website that puts nzPkey firmware on a board. It lets you:

- **Detect** an ESP32-S3 or ESP32-S2 board and see its firmware
- **Flash or update** it with a firmware file from your computer. An update keeps the passkeys on the key
- **Erase** it completely

For a Pico or Pico 2, the page checks the `.uf2` file and shows how to copy it to the board.

There is no account and no server. The page runs in your browser and talks to the board over USB.

To view or back up the passkeys on your key, use **[NzKey Vault](https://sornisith.github.io/nzkey-vault/)**.

![NzKey Flash](images/site-official.png)

## Is this the official website?

The only official address is:

```
https://sornisith.github.io/nzkey-flash/
```

**Check the address bar first, then the tag at the top of the page.**

| Tag | Meaning | What to do |
| --- | --- | --- |
| ![Official website](images/tag-official.svg) | Signed by us, and opened at the address it was signed for | Compare the address, then continue |
| ![Not the official website](images/tag-not-official.svg) | Our signed files, copied to another address | Close the page. It cannot flash |
| ![Warning: This is a copy site](images/tag-copy.svg) | Not signed, for example a test copy | Do not connect a key that you use |

> [!WARNING]
> A tag alone is not proof. Someone can change the code and show a green tag on a fake website. They cannot use our address, so **always check the address bar**.

## How to use it

You need Chrome or Edge on a computer. Firefox and Safari cannot flash boards.

1. Unplug the board, hold its **BOOT** button, plug it in and release the button.
2. Open the official website and select **Detect board**.
3. Choose the firmware file (`.bin`) and select **Update firmware** or **Flash firmware**.
4. When it is finished, unplug the board and plug it in again without holding the button.

**The page does not check who made a firmware file.** It shows the SHA-256 of the file. Compare it with the one your seller gave you.

**Erase deletes everything on the board, including all passkeys.** Make a backup with NzKey Vault first.

Boards with Secure Boot or flash encryption cannot be updated with this page.

## Check it yourself

- **Your file stays on your computer.** The start of [index.html](index.html) has the rule `connect-src 'none'`, which tells the browser to block connections from the page.
- **The code is readable.** It is not compressed. Reading the file, flashing and erasing are in [loader.js](loader.js).
- **The files are signed**, with the same key as NzKey Vault. With [Node.js](https://nodejs.org) 22 or later, this compares every file of the website with our signature:

  ```sh
  git clone https://github.com/SORNISITH/nzkey-flash
  cd nzkey-flash
  node verify/release.mjs verify https://sornisith.github.io/nzkey-flash/ verify/signer.pem
  ```

Signing key fingerprint (SHA-256):

```
4dbad5e6 25b33ca9 aa992028 198d2abc 8fc4e6ab e8558e03 80d63a85 d5fef3b1
```

This repository has the website only. The firmware is not part of it.

## License

[GNU AGPL v3](LICENSE)
