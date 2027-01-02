=== greet ===
{ flag("met_ysolde"):
    "Oh! It's you again." Ysolde tucks a thread behind her ear.
- else:
    A slight woman with ink-stained fingers looks up from her loom. "Visitors? How lovely. I'm Ysolde, the weaver."
    ~ setFlag("met_ysolde", true)
}
-> END

=== topic_name ===
"Ysolde. My mother named me after a song."
-> END

=== topic_job ===
"I weave. Wool, linen — and once, when I was young, cloth from [[moonpetal]] threads that shimmered like the night sky."
-> END

=== topic_moonpetal ===
{
- quest("q_moonpetal") == 0:
    "Moonpetals bloom only at [[night]], on the [[lake]] shore past the tavern. If you brought me three, I could weave a cloak fit for a queen — or for you."
    ~ setQuest("q_moonpetal", 10)
- quest("q_moonpetal") == 100:
    "Does the cloak fit? It suits you."
- has("moonpetal", 3):
    "Three moonpetals, still glowing!"
    ~ take("moonpetal", 3)
    ~ give("moonweave_cloak", 1)
    "Here. Moonweave. It's light as breath and turns a blade better than leather."
    ~ setQuest("q_moonpetal", 100)
- else:
    "Three petals. They bloom between nine at night and four in the morning, on the lake shore past the tavern."
}
-> END

=== topic_night ===
"Some things only show themselves after dark. The petals. The lights over the barrow."
~ learn("lights")
-> END

=== topic_lake ===
"Just past the tavern, down by the water. Lovely at dawn."
-> END

=== topic_bye ===
"Mind how you go."
-> END

=== topic_unknown ===
"I'm afraid I wouldn't know."
-> END
