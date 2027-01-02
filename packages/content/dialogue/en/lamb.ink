=== greet ===
{ quest("q_lamb") == 100:
    The lamb bleats happily and goes back to cropping the grass.
    -> END
}
{ quest("q_lamb") >= 10:
    The lamb bleats, shivering, and trots to your side. It means to stay there.
    ~ setFlag("lamb_found", true)
    ~ follow("lamb", true)
- else:
    A muddy white lamb bleats at you from the edge of the trees. It looks lost.
}
-> END

=== topic_name ===
The lamb has no name. Tam only ever calls her "you daft thing".
-> END

=== topic_job ===
Baa.
-> END

=== topic_bye ===
Baa.
-> END

=== topic_unknown ===
The lamb looks at you. Baa.
-> END
