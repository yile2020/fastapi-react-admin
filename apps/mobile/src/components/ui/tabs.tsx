import { Text, TextClassContext } from '@/components/ui/text'
import { cn } from '@/lib/utils'
import * as TabsPrimitive from '@rn-primitives/tabs'
import { Platform } from 'react-native'

function Tabs({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return <TabsPrimitive.Root className={cn('flex flex-col gap-ui-sm', className)} {...props} />
}

function TabsList({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.List>) {
  return (
    <TabsPrimitive.List
      className={cn(
        'bg-muted flex flex-row items-stretch justify-center rounded-ui-small p-ui-xs',
        Platform.select({ web: 'inline-flex w-fit', native: 'w-full' }),
        className,
      )}
      {...props}
    />
  )
}

function TabsTrigger({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  const { value } = TabsPrimitive.useRootContext()
  return (
    <TextClassContext.Provider
      value={cn(
        'text-foreground dark:text-muted-foreground text-ui-secondary font-medium',
        value === props.value && 'dark:text-foreground',
      )}
    >
      <TabsPrimitive.Trigger
        className={cn(
          'min-h-ui-touch flex flex-row items-center justify-center gap-ui-sm rounded-ui-small border border-transparent px-ui-sm py-ui-xs',
          Platform.select({
            web: 'focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:outline-ring web:h-[calc(100%-1px)] inline-flex cursor-default whitespace-nowrap transition-[color,box-shadow] focus-visible:outline-1 focus-visible:ring-[3px] disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0',
          }),
          props.disabled && 'opacity-50',
          props.value === value && 'bg-background dark:border-foreground/10 dark:bg-input/30',
          className,
        )}
        {...props}
      />
    </TextClassContext.Provider>
  )
}

function TabsContent({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content className={cn(Platform.select({ web: 'flex-1 outline-none' }), className)} {...props} />
  )
}

export { Tabs, TabsContent, TabsList, TabsTrigger }


export function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: readonly {
    value: T
    label: string
    count?: number
    testID?: string
    disabled?: boolean
    icon?: React.ReactNode
  }[]
  value: T
  onChange: (value: T) => void
}) {
  return (
    <Tabs value={value} onValueChange={(next) => onChange(next as T)}>
      <TabsList className="flex-row">
        {options.map((option) => (
          <TabsTrigger
            key={option.value}
            value={option.value}
            testID={option.testID}
            disabled={option.disabled}
            className="flex-1 px-ui-xs"
          >
            {option.icon}
            <Text className="shrink text-center text-ui-secondary" numberOfLines={2}>
              {option.count === undefined ? option.label : `${option.label} ${option.count > 99 ? '99+' : option.count}`}
            </Text>
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  )
}
