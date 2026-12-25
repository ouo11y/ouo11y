# One AAR, optional libraries

- The module `sdk` adds the source folders of the other modules to its own `main` source set. The published POM then names the Kotlin standard library only, and React Native can still vendor the modules one by one.
- An optional library is `compileOnly` and touched from a class of its own, reached only after a check that the library's class loads. The classes verify lazily on ART, so an app without the library never loads ours.
- `compileOnly` means R8 sees missing classes in an app without the library: the consumer rules need `-dontwarn` for each.
- Test the released form: `sample` is minified, and its `without` flavour is the base for size and time.
