#!/bin/sh
# The `toy-box` command of the npm package: it becomes the binary of the platform package its package
# manager installed with it, so the server keeps this process, its signals, and its restarts. The
# package manager picks that package by platform, so this runs whichever one it finds.

# npm and Vite+ nest the platform package inside this one, while bun and pnpm place it beside it.
package=$(dirname "$(realpath "$0")")
for binary in \
  "$package"/node_modules/@lostintangent/toy-box-*/toy-box \
  "$package"/../toy-box-*/toy-box; do
  [ -x "$binary" ] && exec "$binary" "$@"
done

echo "Toy Box couldn't find its binary, which installs with @lostintangent/toy-box. It runs on Apple silicon Macs, and on Linux or WSL2 with x64 or Arm64 and glibc, such as Ubuntu, Debian, or Fedora. Otherwise, reinstall @lostintangent/toy-box." >&2
exit 1
