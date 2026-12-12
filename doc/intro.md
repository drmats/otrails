# Technical Intro

<br />




## prerequisities

### dependencies

* install **[podman](https://podman.io/)** on your system - this is the only
    system-wide depencency (follow
    [official installation instructions](https://podman.io/docs/installation),
    [Red Hat podman-mac article](https://www.redhat.com/sysadmin/run-containers-mac-podman)
    or [Red Hat podman-windows article](https://www.redhat.com/sysadmin/run-podman-windows))

### containers

* create and start [PostGIS](https://hub.docker.com/r/postgis/postgis)
    container - follow a _very short_ instructions in the **quickstart** section in
    [**Containerized PostgreSQL/PostGIS**](./postgres.md) document
* pull [node](https://hub.docker.com/_/node) image - follow
    _even shorter_ instructions in the **quickstart** section in
    [**Containerized Nodejs**](./nodejs.md) document

<br />




## a note on macos

Running containers on Apple Silicon architecture can be problematic,
in particular due to its slowness. As an alternative for local development
and for `node` frontend/backend dev only, you can setup your environment using
[Volta](https://volta.sh/). `package.json` already contains required
`node` and `yarn` versions. In most cases, Volta will do
the heavy lifting for you.

Volta will read the `package.json` file and see the `volta` key along with
`node` version. If you don't already have the required version installed,
it will automatically download and install it for you. Volta will manage
the switch: Once you're in the project directory, Volta will seamlessly switch
your active `node` version to the one specified in the `package.json`.

<br />




## virtual environment

This project relies on tools installed within containers (`node`, `yarn`,
`postgresql`), so in order to ease the development process a python-like
["virtualenv" script is provided](../.venv), with all paths and command
alias definitions (`bash` and `zsh` compatible).

Please make sure you're in the **repository root** directory and have `podman`
command available (`podman --version` should print `podman version x.x.x`).

### enable

Open terminal inside project directory and type:

```bash
. ./.venv
```

> In order to interact with the project you should invoke above command **once
> per every new terminal session** (new terminal window, new tmux pane etc.).

### check

* `node -v` (should print `v20.11.0`)
* `npm --version` (should print `10.2.4`)
* `yarn --version` (should print `1.22.19`)
* `psql --version` (should print
    `psql (PostgreSQL) 16.1 (Debian 16.1-1.pgdg110+1)`)

<br />




## package management

Project uses `workspaces` and it's packages are currently managed with
[`yarn-classic`](https://classic.yarnpkg.com/en/docs) (which is provided
with [node](https://hub.docker.com/_/node) container image).

In order to install or update packages needed by project, open terminal
inside repository root and type:

```bash
yarn
```

> Don't forget about enabling **virtual environment** first.

<br />




## vs code workspace for development

Open `.vscode/otrails.code-workspace` file.

<br />




## variables interface

For code-independent variables store (e.g. directory names, hosts, ports,
passwords, etc.) this project uses simple `key-val` mechanism implemented as
[small set of functions](../packages/common/scripts/vars.js) operating on
a single **JSON** file (`data/vars.json`). These variables are meant to be
customizable between environments and - depending on particular scenario - can
be baked into `dist` output files during build process or read dynamically.

* list all variables
    ```
    yarn vars
    ```
* add
    ```
    yarn vars set [KEY] [VAL]
    ```
* remove
    ```
    yarn vars del [KEY]
    ```

<br />




## setup & workflow

1. **Virtual Environment**:
   ```bash
   . ./.venv
   ```
   *Run this once per terminal session.*

2. **Variables Management** (project-specific):
   - List: `yarn vars`
   - Set: `yarn vars set [KEY] [VAL]`
   - Delete: `yarn vars del [KEY]`

3. **Database Setup**:
   - create/start PostGIS container using `podman` (see [postgres](`./postgres.md`)).
   - set database access variables, e.g.:
    ```bash
    yarn vars set dbHost localhost:5432
    yarn vars set dbName otrails
    yarn vars set dbUser robot
    yarn vars set dbPass robot
    ```

### running the project - development mode

- **CLI (data processing/management)**:
    ```bash
    yarn dev:cli   # continuous build mode
    yarn cli <cmd> # execute a command
    ```

- **service (backend)**:
    ```bash
    yarn start:service:dev
    ```

- **web (frontend)**:
    ```bash
    yarn start:web:dev
    ```

<br />




## command line interface

Basic tool for testing, prototyping, running tasks and interactive development
is maintained in [`packages/cli/`](../packages/cli/) project directory.

* continuous build (watches project files and automatically rebuild on change)
    ```
    yarn dev:cli
    ```
* typecheck and lint
    ```
    yarn test:cli
    ```
* production build
    ```
    yarn build:cli
    ```
* running
    ```
    cli --help
    ```
    ```
    cli <command>

    Commands:
    cli hello                                            database connection and versions
    cli dev [cwd]                                        development console
    cli db-size [name]                                   check database size
    cli wipe-all-data                                    wipe all data from postgis database
    cli extract-garmin-data [zipFileName] [userShortId]  (1) uncompress contents of garmin export
    cli fetch-images [userShortId]                       (2) fetch all export-data images
    cli process-summaries [userShortId]                  (3) process summarized activities
    cli process-tcxes [userShortId]                      (4) process tcx-file activities
    cli process-fits [userShortId]                       (5) process fit-file activities
    cli ingest-garmin-data [zipFileName] [userShortId]   ingest garmin user data (automate 5 steps)
    cli process-igcs [folder] [userShortId]              process igc flights
    cli setup-views                                      database views setup
    cli bake-tiles                                       bake mbtiles file
    cli prepare-base-maps                                prepare base maps
    cli init-proxy-tiles [name] [url]                    initialize named tile proxy
    cli init-all-proxy-tiles                             initialize defined set of cached tile proxies

    Options:
    --version  Show version number
    --help     Show help

    Visit https://wchmurach.com.pl/
    ```

### example session

```
cli hello
```
```
database in use: localhost:5432/otrails

app name: @xcmats/otrails-cli-0.0.1
app build: 25836d9-2024-01-30T08:52:02+01:00

executing: 3e62ef052ba57761c6b8.sql
    PostgreSQL 16.1 (Debian 16.1-1.pgdg110+1) on x86_64-pc-linux-gnu
    compiled by gcc (Debian 10.2.1-6) 10.2.1 20210110
    64-bit

executing: c5fd6e9e00b3d255f642.sql
    POSTGIS: "3.4.1 ca035b9"
    PGSQL: "160"
    GEOS: "3.9.0-CAPI-1.16.2"
    LIBXML: "2.9.10"
    LIBJSON: "0.15"
    LIBPROTOBUF: "1.3.3"
    WAGYU: "0.5.0 (Internal)"
```
