# Dependency check

- Date: 2026-12-03
- Type: payload-plugin
- Worth an automatic dependency check: yes
- Reason: Payload and its peer packages move often, and a grouped monthly check keeps a data-handling plugin current

Monthly, one grouped pull request per ecosystem. The PR runs the tests and the leak check; red never merges.
Deliberate pins (Paper API, Minecraft versions) are excluded. Downloaded test jars are checked by scripts/check-test-jars.sh.
