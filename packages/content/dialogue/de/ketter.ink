// Ketter, Wache am Gildengewölbe (deutsch). Dieselben Knoten wie dialogue/en/ketter.ink.
=== greet ===
{ flag("w_ketter"):
    Ketter weicht deinem Blick aus. „Es ist offen. Na los.“
    -> END
}
{ flag("met_ketter"):
    „Immer noch nein. Niemand kommt vorbei.“
- else:
    Eine große Wache mit Stahlhaube steht vor einer Eisentür, die direkt in den Fels gehauen ist. „Das ist das [[vault=Gewölbe]]. Niemand kommt ohne Meister Vanes Siegel vorbei. Niemand.“
    ~ setFlag("met_ketter", true)
}
-> END

=== topic_name ===
„Ketter. Gewölbewache, seit zwölf Jahren.“
-> END

=== topic_job ===
„Ich stehe hier. Ich halte Leute fern. Darin bin ich sehr gut.“
-> END

=== topic_vault ===
„Eisentür, Steinwände, der Herzstein hinten. Seit der Probe war niemand drin.“
-> END

=== topic_stranger ===
{ flag("w_pip"):
    -> confess
}
„Ich habe keine Fremden gesehen. Ich sehe die Tür.“
-> END

=== topic_lady ===
{ flag("w_pip"):
    -> confess
}
„Welche Dame?“
-> END

=== confess ===
Er schaut die Straße hinunter, dann wieder auf die Tür, und alle Steifheit weicht aus ihm. „Die Kleine hat es gesehen, was?“ Er öffnet die Faust: ein Kristallsplitter, schwach leuchtend. „Damit hat sie mich bezahlt. Ein grauer Umhang, eine leise Stimme. Sie sagte, sie müsse den Stein nur sehen. Sie sagte, sie komme wieder.“ Er schluckt. „Geht rein, wenn ihr wollt. Ich halte euch nicht auf.“
~ setFlag("w_ketter", true)
~ setFlag("vault_open", true)
~ learn("sefa")
-> END

=== topic_bye ===
„Weitergehen.“
-> END
