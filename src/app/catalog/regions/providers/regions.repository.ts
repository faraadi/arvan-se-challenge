import { Inject, Injectable } from '@nestjs/common'

import { PrismaService } from '@/lib/modules/prisma/prisma.service'

import type { RegionView } from '@/app/catalog/regions/types/region.types'

@Injectable()
export class RegionsRepository {
	constructor(
		@Inject(PrismaService) private readonly prisma: PrismaService,
	) {}

	findActive(): Promise<RegionView[]> {
		return this.prisma.region.findMany({
			where: { isActive: true },
			orderBy: { code: 'asc' },
			select: { id: true, code: true, name: true },
		})
	}

	findByCode(code: string): Promise<RegionView | null> {
		return this.prisma.region.findUnique({
			where: { code },
			select: { id: true, code: true, name: true },
		})
	}
}
