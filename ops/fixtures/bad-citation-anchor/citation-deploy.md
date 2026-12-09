   It stops the server with `KillSignal=SIGINT`, because the server shuts
   down gracefully on Ctrl+C only ([main.rs:236-243](../../server/src/main.rs#L236)) and systemd's default
   SIGTERM would cut the in-flight webhook answers and the sweep's abort-and-await
   ([main.rs:221-226](../../server/src/main.rs#L218)); it reads `/etc/novel/novel.env` and restarts on
   failure.
