#!/bin/sh
# Install as find and stat on the isolated Linux guest's PATH.
race=$HOME/fixture/Race
gates=$HOME/gates

case ${0##*/} in
    find)
        if [ "$PWD" = "$race" ] && [ "$1 $2 $3 $4" = '-P . -mindepth 1' ]; then
            if mkdir "$gates/first-started" 2>/dev/null; then
                release=$gates/release-first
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
        fi
        exec /usr/bin/find "$@"
        ;;
    stat)
        /usr/bin/stat "$@" || exit $?
        for arg do
            if [ "$arg" = "$race" ]; then
                touch "$gates/watch-sampled"
                break
            fi
        done
        ;;
    *) exit 64 ;;
esac
