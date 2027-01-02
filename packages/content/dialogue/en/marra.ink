=== greet ===
{ flag("met_marra"):
    "Back by the fire? Sit, sit."
- else:
    A broad woman with flour-white hair waves you towards the fire. "Shut that door before the cold gets in! Welcome to the Cold Hearth, warmest room on [[vesk_tor]]. I'm Marra. Soup's hot, beds are clean, and I don't ask questions."
    ~ setFlag("met_marra", true)
}
-> END

=== topic_name ===
"Marra. I've kept the Hearth since my husband went down the [[deep_cut]] and didn't come up."
-> END

=== topic_trade ===
"Let's see what's on the shelf."
~ shop()
-> END

=== topic_job ===
"Innkeeper. I feed miners and I listen to them. That's the whole of it. If you want to [[trade]], I've bread and ale and what the ferry brings."
-> END

=== topic_deep_cut ===
"The old mine. Tesk says there's something cold moving in the low galleries, and a crew of guild miners gone wild down there besides. He'd know, he's the last one still going down."
~ learn("tesk")
-> END

=== topic_tesk ===
"Old Tesk. He's at the mine head most days, under the quarry."
-> END

=== topic_guild ===
"Vane's guild pays my licence and drinks my ale. I keep my opinions in the soup."
-> END

=== topic_refugees ===
"I feed them when I can. Vane says it's bad for business." She sniffs. "It's my business."
-> END

=== topic_bye ===
"Mind the step, it's iced."
-> END
