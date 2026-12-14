# The calendar disagrees

The room service was built in the first documentation trial. Its caller sees a record with a status and booking description. Its receipt is the identity of the holder of a specific room and hour. The original [Gamma source](../04-bench/exp6-first-use/rooms/main.gamma) stayed unchanged.

[The booking rule](../04-bench/exp6-first-use/rooms/main.outcomes.json) covers two initially free slots. The task saves the checked room before the claim. Recovery gets that room from the checkpoint, then queries the calendar. The generated decisions include two lookup sites because a timed-out read can retry. The compiler tracked eight argument copies including both uses of the saved room. TLC visited 22 control states and 36 recipient states. Both direct and interrupted SQLite runs returned the expected public view for each order.

A third order exercises a [real adapter](../04-bench/exp6-first-use/rooms/rooms.test.mjs). After the reply was lost, a new process resumed the ticket. The audit matched the stored booking and the ticket. Changing only the calendar's customer produced `wrong-request` while the ticket still said `Booked`. Replacing its operation key produced `unauthorized-commit`.

The original multi-process race still matters. The new model starts with a free slot and one authorization. Availability, conflicts and competition between two customers remain in the independent application tests. The [six-project run](../04-bench/exp6-first-use/verify.mjs) passed all 39 tests and rejected the program and host edits in each project.
