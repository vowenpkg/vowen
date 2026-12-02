# Reclaim Rust build space

Use the Rust target sweep when a task needs a known amount of available disk space:

```sh
node .vowen/scripts/rust-target-sweep.mts --projects --ensure-free 22GiB --fix
```

The size is a minimum free-space floor on the projects filesystem. It is not the amount to delete. The command accepts positive `KiB`, `MiB`, and `GiB` sizes. It returns before scanning build directories when the floor is already met.

Below the floor, the sweep ranks Cargo `target/` directories by allocated size. It includes fresh directories in this mode. It deletes one directory at a time and measures available space again. It stops when the measured floor is met. Targets on another filesystem are excluded. Snapshots or open files can delay recovery, so the sweep does not count a directory's size as reclaimed space.

Omit `--fix` to preview the candidates. The preview does not delete files. A demand run exits unsuccessfully if the requested floor remains unmet, including a preview. Do not combine `--ensure-free` with `--stale-days`.

Any visible Cargo or rustc process blocks deletion across the selected checkouts. The sweep stops if process inspection fails. This conservative check also protects builds started outside their checkout. It checks activity again before each deletion. A process check cannot prevent a new build from starting during deletion. Do not start builds while a sweep is deleting targets.

The sweep rejects symbolic target directories, symbolic checkout directories, and paths containing glob characters. It checks directory identity again before deletion and verifies that the target disappeared. Source files, manifests, and custom Cargo output directories are outside the deletion scope.

For routine cleanup, omit `--ensure-free`. The default policy keeps targets whose newest top-level modification is within seven days. This age check is an estimate, so the process check still runs before deletion.
