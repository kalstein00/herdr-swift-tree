#!/bin/sh
# Install as find and stat on the isolated Linux guest's PATH.
tree=$HOME/fixture
gates=$HOME/gates

case ${0##*/} in
    find)
        if [ "$1 $2 $3 $4" != '-P . -mindepth 1' ]; then
            exec /usr/bin/find "$@"
        fi
        case "$PWD" in
            "$tree/Stable")
                printf 'read\n' >> "$gates/stable-reads"
                exec /usr/bin/find "$@"
                ;;
            "$tree/Race") ;;
            "$tree/Target")
                gates=$gates/link
                mkdir -p "$gates" || exit $?
                ;;
            *) exec /usr/bin/find "$@" ;;
        esac
        if mkdir "$gates/first-started" 2>/dev/null; then
            release=$gates/release-first
            /usr/bin/find "$@" || exit $?
            touch "$gates/first-read"
        elif mkdir "$gates/second-started" 2>/dev/null; then
            release=$gates/release-second
        else
            exec /usr/bin/find "$@"
        fi
        checks=0
        while [ ! -e "$release" ] && [ "$checks" -lt 200 ]; do
            checks=$((checks + 1))
            sleep 0.10
        done
        [ "$release" = "$gates/release-first" ] && exit 0
        exec /usr/bin/find "$@"
        ;;
    stat)
        /usr/bin/stat "$@" || exit $?
        for arg do
            case "$arg" in
                "$tree/Race") touch "$gates/watch-sampled" ;;
                "$tree/Stable") touch "$gates/stable-sampled" ;;
                "$tree/Target") mkdir -p "$gates/link" && touch "$gates/link/watch-sampled" ;;
            esac
        done
        ;;
    *) exit 64 ;;
esac
